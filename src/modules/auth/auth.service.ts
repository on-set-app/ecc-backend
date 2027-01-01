import { Injectable } from "@nestjs/common";
import type {
  AccountType,
  AuthProvider,
  ConsentDoc,
  Prisma,
  User,
} from "@prisma/client";

import type {
  EmailStatusInput,
  EmailStatusResult,
  LoginLocale,
  OtpRequestInput,
  OtpVerifyInput,
  RefreshInput,
  SetAccountTypeInput,
  SetRoleInput,
  SignupConsentInput,
  TokenPair,
  UserRole,
} from "@shared";
import { isKnownConsentDocVersion, SIGNUP_AGE_CONFIRMATION_DOC } from "@shared";

import { isUniqueViolation } from "../../common/errors/prisma-errors";
import { rateLimitIpKey } from "../../common/net/rate-limit-ip-key";
import {
  AccountExistsError,
  AccountLockedError,
  AccountTypeAlreadySetError,
  AccountTypeUnavailableError,
  AdminAuthRequiredError,
  ConsentVersionUnknownError,
  ProfileLockedRoleSwitchError,
  SignupRequiredError,
} from "../../common/errors/domain-errors";
import { AppConfigService } from "../../config/config.service";
import { PrismaService } from "../../infra/prisma/prisma.service";
import {
  lockUserForRoleWrite,
  ReferralRedemptionService,
  type RedemptionPlan,
} from "../referral/referral-redemption.service";
import { GuardianMinors } from "../guardian/guardian-minors";
import { isRestorable } from "../users/account-hold";
import {
  AccountRestoreService,
  restoredFlags,
  type RestoredAccount,
} from "../users/account-restore.service";
import { UsersService } from "../users/users.service";

import { consumeAuthRateLimit } from "./auth-rate-limit";
import {
  accountExists,
  FINISHED_ACCOUNT_INCLUDE,
  FINISHED_ACCOUNT_SELECT,
  finishedAccountRole,
  type FinishedAccountCandidate,
} from "./finished-account";
import { RATE_LIMIT_SCOPES } from "./otp/otp.constants";
import { OtpService } from "./otp/otp.service";
import {
  isGuardianAccount,
  readTypePending,
  toTokenUser,
} from "./session-user";
import { TokenService, type IssuedPair } from "./tokens/token.service";

export interface AuthContext {
  readonly userAgent?: string;
  readonly ip?: string;
}

/** The role half of POST /auth/role: what a role write needs. */
type RoleChoice = Pick<SetRoleInput, "role" | "referralCode" | "deviceId"> & {
  // UX phase B7: KID_TALENT too, for a guardian account (never from the body
  // of POST /auth/role, whose schema still refuses it).
  readonly accountType?: AccountType;
};

/**
 * Round 4: an account made by the password, Apple or Google sign-up. It is
 * created with its consent, its role confirmed and its referral seat taken
 * exactly as otp/verify + POST /auth/role leave a new account. UX phase B1:
 * without `role` it is created with no type yet, as otp/verify leaves it
 * (POST /auth/account-type sets it; referral code and device id wait too).
 */
export interface NewAccount {
  readonly email: string;
  /**
   * The address is proven (a provider vouched for it): emailVerifiedAt now.
   * Otherwise (a password sign-up), UX phase B1: the account must prove it
   * by code (emailVerificationRequired).
   */
  readonly emailVerified: boolean;
  readonly passwordHash?: string;
  readonly fullName?: string | null;
  readonly role?: Exclude<UserRole, "ADMIN">;
  readonly referralCode?: string;
  readonly deviceId?: string;
  readonly consent: SignupConsentInput;
  /** The Apple/Google account it is created from, linked in the same write. */
  readonly identity?: {
    readonly provider: AuthProvider;
    readonly subject: string;
    readonly email: string | null;
    readonly emailVerified: boolean;
    readonly isPrivateRelay: boolean;
  };
}

/** The account type POST /auth/role's funnel sends with each role. */
const ACCOUNT_TYPE_FOR_ROLE = {
  TALENT: "ADULT_TALENT",
  PRODUCER: "AGENT_CLIENT",
} as const satisfies Record<
  NonNullable<NewAccount["role"]>,
  SetRoleInput["accountType"]
>;

// The mobile doors. Admin accounts use /v1/admin/auth/* exclusively.
const MOBILE_ROLES = ["TALENT", "PRODUCER"] as const;

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly otp: OtpService,
    private readonly tokens: TokenService,
    private readonly users: UsersService,
    private readonly config: AppConfigService,
    private readonly referrals: ReferralRedemptionService,
    // UX phase B7: opens the GUARDIAN account type.
    private readonly guardianMinors: GuardianMinors,
    // Update 5: a sign-in within 30 days after a deletion restores it.
    private readonly restorer: AccountRestoreService,
  ) {}

  /**
   * Round 4 set 2 (§1.1): does this address already have an account? True
   * for a finished account or a live admin (finished-account.ts); false for
   * no row, a half-made row and a deleted one — exactly the addresses verify
   * without a signup block signs in (or sends to the back office). Writes
   * nothing but its own rate-limit counters, and sends no email.
   */
  async emailStatus(
    input: EmailStatusInput,
    ctx: AuthContext = {},
  ): Promise<EmailStatusResult> {
    const now = new Date();
    const title = "Too many email checks; try again later";
    const limits = this.config.emailStatus;
    if (ctx.ip) {
      await consumeAuthRateLimit(
        this.prisma,
        `${RATE_LIMIT_SCOPES.STATUS_IP}:${rateLimitIpKey(ctx.ip)}`,
        limits.maxPerIpPerHour,
        now,
        title,
      );
    }
    await consumeAuthRateLimit(
      this.prisma,
      `${RATE_LIMIT_SCOPES.STATUS_EMAIL}:${input.email}`,
      limits.maxPerHour,
      now,
      title,
    );

    const user = await this.prisma.user.findUnique({
      where: { email: input.email },
      select: { ...FINISHED_ACCOUNT_SELECT, erasedAt: true },
    });
    return { exists: accountExists(user) || isRestorableAccount(user, now) };
  }

  async requestOtp(
    input: OtpRequestInput,
    ctx: AuthContext = {},
  ): Promise<void> {
    // The response is 204 either way, so looking the account up here leaks
    // nothing; it only picks the language and the copy of the email —
    // sign-in for an address that has an account (the same answer as
    // email/status), "create your account" otherwise.
    const existing = await this.prisma.user.findUnique({
      where: { email: input.email },
      select: { locale: true, erasedAt: true, ...FINISHED_ACCOUNT_SELECT },
    });
    await this.otp.request(input.email, {
      locale: toLoginLocale(existing?.locale ?? input.locale),
      ip: ctx.ip,
      purpose:
        accountExists(existing) || isRestorableAccount(existing, new Date())
          ? "SIGN_IN"
          : "SIGN_UP",
    });
  }

  async verifyOtp(
    input: OtpVerifyInput,
    ctx: AuthContext = {},
  ): Promise<TokenPair> {
    const { email } = input;

    // Consent versions are validated BEFORE an attempt is spent — a stale
    // client with an unknown legal version gets a clean 400 and can retry
    // with the same code.
    if (input.signup) {
      this.assertKnownConsentVersions(input.signup.consent);
    }

    const codeHash = await this.otp.check(email, input.code);

    const existing = await this.prisma.user.findUnique({
      where: { email },
      include: FINISHED_ACCOUNT_INCLUDE,
    });
    await this.refuseWithoutConsuming(email, codeHash, existing, input.signup);

    await this.otp.consume(email, codeHash);

    const found = existing
      ? { user: existing as User, created: false }
      : await this.createUserWithConsent(
          email,
          input.signup as NonNullable<OtpVerifyInput["signup"]>,
        );
    const { created } = found;
    let { user } = found;

    // Decision H: a deleted account is locked, not gone. The code is consumed
    // first so the door never reveals account state to someone without the
    // mailbox in hand. Update 5: within the 30 days after the deletion the
    // code restores it instead (a signup block sent with it is ignored:
    // the account comes back as it was).
    let restored: RestoredAccount<typeof user> | null = null;
    if (user.deletedAt) {
      restored = await this.restorer.restoreOnSignIn(user);
      if (!restored) {
        throw new AccountLockedError(
          "Account locked",
          "This account was deleted and is locked. Contact support to restore it.",
        );
      }
      user = restored.user;
    }
    const accountRestored = restored !== null;

    if (user.role === "ADMIN") {
      throw new AdminAuthRequiredError(
        "Admin accounts sign in through the back office.",
      );
    }

    const verified =
      user.emailVerifiedAt === null ? await this.proveEmail(user) : user;

    const signedIn =
      input.signup && !created && !accountRestored
        ? await this.applySignup(verified, input.signup)
        : verified;

    const pair = await this.tokens.issuePair({
      userId: signedIn.id,
      role: signedIn.role,
      userAgent: ctx.userAgent,
      ip: ctx.ip,
    });

    return {
      ...tokenPair(pair, signedIn, this.guardianMinors.isOn()),
      isNewAccount: created,
      ...restoredFlags(restored),
    };
  }

  /**
   * Update 5, for the password and Apple/Google doors: a sign-in that found
   * `user` deleted. Within the 30 days: the restored row (the door signs it
   * in, with accountRestored, and accountRestoredPartly after the day-7
   * release). Past it: ACCOUNT_LOCKED, as before.
   */
  async restoreOrLock<U extends User>(
    user: U,
    locked: () => Error,
  ): Promise<RestoredAccount<U>> {
    const restored = await this.restorer.restoreOnSignIn(user);
    if (!restored) throw locked();
    return restored;
  }

  async setRole(
    userId: string,
    input: SetRoleInput,
    ctx: AuthContext = {},
  ): Promise<TokenPair> {
    try {
      return await this.applyRole(userId, input, ctx);
    } catch (err) {
      // Two role calls raced on one user's first redemption: the loser's
      // insert hit the unique userId and rolled back with its seat. Run
      // again: it now finds the winner's redemption and takes nothing.
      if (!isUniqueViolation(err)) throw err;
      return this.applyRole(userId, input, ctx);
    }
  }

  private async applyRole(
    userId: string,
    input: SetRoleInput,
    ctx: AuthContext,
  ): Promise<TokenPair> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: {
        talentProfile: true,
        producerProfile: true,
        referralRedemption: { select: { id: true } },
      },
    });

    if (user.role === "ADMIN") {
      throw new ProfileLockedRoleSwitchError(
        "Admin accounts cannot change role via this endpoint.",
      );
    }

    const hasTalent =
      user.talentProfile !== null && user.talentProfile.deletedAt === null;
    const hasProducer =
      user.producerProfile !== null && user.producerProfile.deletedAt === null;
    const alreadyConfirmed =
      user.role === input.role && user.roleConfirmedAt !== null;

    if (!alreadyConfirmed) {
      if (input.role === "TALENT" && hasProducer) {
        throw new ProfileLockedRoleSwitchError(
          "Cannot switch to TALENT while an active producer profile exists.",
        );
      }
      if (input.role === "PRODUCER" && hasTalent) {
        throw new ProfileLockedRoleSwitchError(
          "Cannot switch to PRODUCER while an active talent profile exists.",
        );
      }
    }

    // Talent referral program (contract §4). Only a talent still without a
    // talent profile and without a redemption is asked for a code: existing
    // talents and repeat calls are never affected. Every refusal is thrown
    // here, before anything is written.
    const plan: RedemptionPlan | null =
      input.role === "TALENT" && !hasTalent && !user.referralRedemption
        ? await this.prepareRedemption(user, input, ctx)
        : null;
    // Leaving TALENT may give the seat back; releaseInTx decides on the
    // state it reads under the row lock.
    const mayRelease =
      input.role !== "TALENT" && user.referralRedemption !== null;

    if (alreadyConfirmed) {
      // Already confirmed: accountType is immutable once set, but a
      // pre-backfill NULL may be filled in by a re-confirm from the new
      // funnel (zod already guarantees role/accountType consistency).
      const fill = input.accountType !== undefined && user.accountType === null;
      if (!fill && !plan && !mayRelease) return this.reissueFor(user, ctx);
      const updated = await this.prisma.$transaction(async (tx) => {
        await lockUserForRoleWrite(tx, userId);
        if (mayRelease) await this.referrals.releaseInTx(tx, userId);
        if (plan) await this.referrals.redeemInTx(tx, userId, plan);
        return tx.user.update({
          where: { id: userId },
          data: fill ? { accountType: input.accountType } : {},
        });
      });
      return this.reissueFor(updated, ctx);
    }

    const updated = await this.prisma.$transaction((tx) =>
      this.confirmRoleInTx(tx, userId, input, plan),
    );

    return this.reissueFor(updated, ctx);
  }

  /**
   * UX phase B1: POST /auth/account-type — the type an account created
   * without one chooses, once. TALENT and PRODUCER make the role write of
   * POST /auth/role (confirmed role, account type, referral seat for a
   * talent; no profile, as there); GUARDIAN is refused until that flow
   * opens (UX phase B7: with GUARDIAN_MINORS on, it types a guardian
   * account, a TALENT account of type KID_TALENT). Choosing the type the account already has is answered like the
   * first time (see keepAccountType: it can still take a talent's referral
   * seat); a different one is refused. The state is read again under the
   * role-write lock, so of two parallel calls exactly one writes and the
   * other sees its result (no second referral seat). Other devices are
   * signed out only when this call writes something.
   */
  async setAccountType(
    userId: string,
    input: SetAccountTypeInput,
    ctx: AuthContext = {},
  ): Promise<TokenPair> {
    const guardian = input.type === "GUARDIAN";
    if (guardian && !this.guardianMinors.isOn()) {
      throw new AccountTypeUnavailableError(
        "Account type not available",
        "Parent or guardian accounts are not open yet.",
        { type: input.type },
      );
    }
    // UX phase B7: a guardian account is a TALENT account of type KID_TALENT
    // (its one profile is the child's). Minors are outside the referral
    // programme, so a guardian takes no seat and any code is ignored.
    const role = input.type === "GUARDIAN" ? "TALENT" : input.type;
    const choice: RoleChoice = {
      role,
      accountType: guardian ? "KID_TALENT" : ACCOUNT_TYPE_FOR_ROLE[role],
      referralCode: guardian ? undefined : input.referralCode,
      deviceId: input.deviceId,
    };
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: { referralRedemption: { select: { id: true } } },
    });
    if (!(await readTypePending(this.prisma, userId))) {
      return this.keepAccountType(user, choice, ctx, input.type);
    }

    // The referral check reads through its own connections: before the
    // transaction, as in applyRole. A refusal writes nothing.
    const plan =
      role === "TALENT" && !guardian && !user.referralRedemption
        ? await this.prepareRedemption(user, choice, ctx)
        : null;
    const updated = await this.prisma.$transaction(async (tx) => {
      await lockUserForRoleWrite(tx, userId);
      if (!(await readTypePending(tx, userId))) return null;
      return this.confirmRoleInTx(tx, userId, choice, plan);
    });
    if (updated) return this.reissueFor(updated, ctx);

    // A parallel call (or POST /auth/role) typed the account meanwhile.
    const fresh = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: { referralRedemption: { select: { id: true } } },
    });
    return this.keepAccountType(fresh, choice, ctx, input.type);
  }

  /**
   * An account that already has a type: the same one answers as the first
   * time; another is ACCOUNT_TYPE_ALREADY_SET with the current one.
   *
   * The same type may still write two things, under the role-write lock:
   * - an older row's missing confirmation or account type is filled in;
   * - a TALENT with no live talent profile and no redemption that sends a
   *   referral code takes its seat (a type confirmed earlier through
   *   POST /auth/role, with no code then). The check is the one a first-time
   *   choice runs (prepareRedemption, before the transaction, every refusal
   *   there), and one seat at most: the redemption is read again under the
   *   lock. Without a code, with a redemption already, or once the talent
   *   has a profile, nothing is redeemed (as POST /auth/role).
   * Other devices are signed out only when something is written; a repeat
   * that writes nothing issues a new pair and leaves other sessions alone.
   */
  private async keepAccountType(
    user: User & { referralRedemption: { id: string } | null },
    choice: RoleChoice,
    ctx: AuthContext,
    asked: SetAccountTypeInput["type"],
  ): Promise<TokenPair> {
    // UX phase B7: a guardian account is a TALENT account, but GUARDIAN and
    // TALENT are different choices of it (switch on; off, as before).
    const current = this.currentChoice(user);
    if (current !== asked) throw accountTypeAlreadySet(current);
    const plan =
      choice.role === "TALENT" &&
      user.referralRedemption === null &&
      Boolean(choice.referralCode?.trim()) &&
      !(await this.hasLiveTalentProfile(user.id))
        ? await this.prepareRedemption(user, choice, ctx)
        : null;
    if (!plan && user.roleConfirmedAt !== null && user.accountType !== null) {
      return this.issueFor(user, ctx);
    }
    const { updated, wrote } = await this.prisma.$transaction(async (tx) => {
      await lockUserForRoleWrite(tx, user.id);
      const fresh = await tx.user.findUniqueOrThrow({
        where: { id: user.id },
        include: {
          referralRedemption: { select: { id: true } },
          talentProfile: { select: { deletedAt: true } },
        },
      });
      const freshChoice = this.currentChoice(fresh);
      if (freshChoice !== asked) throw accountTypeAlreadySet(freshChoice);
      const redeemed =
        plan !== null &&
        fresh.referralRedemption === null &&
        (fresh.talentProfile === null ||
          fresh.talentProfile.deletedAt !== null) &&
        (await this.referrals.redeemInTx(tx, user.id, plan));
      if (fresh.roleConfirmedAt !== null && fresh.accountType !== null) {
        return { updated: fresh, wrote: redeemed };
      }
      const filled = await tx.user.update({
        where: { id: user.id },
        data: {
          roleConfirmedAt: fresh.roleConfirmedAt ?? new Date(),
          accountType: fresh.accountType ?? choice.accountType,
        },
      });
      return { updated: filled, wrote: true };
    });
    return wrote ? this.reissueFor(updated, ctx) : this.issueFor(updated, ctx);
  }

  /**
   * UX phase B7: the account-type choice an account holds, as the app names
   * it: GUARDIAN for a guardian account while the switch is on, else its role.
   */
  private currentChoice(
    user: Pick<User, "role" | "accountType">,
  ): UserRole | "GUARDIAN" {
    return this.guardianMinors.isOn() && isGuardianAccount(user)
      ? "GUARDIAN"
      : user.role;
  }

  private async hasLiveTalentProfile(userId: string): Promise<boolean> {
    const profile = await this.prisma.talentProfile.findUnique({
      where: { userId },
      select: { deletedAt: true },
    });
    return profile !== null && profile.deletedAt === null;
  }

  /** The referral check of a role write (contract §4); refuses before any write. */
  private prepareRedemption(
    user: Pick<User, "id" | "email" | "role" | "roleConfirmedAt">,
    input: RoleChoice,
    ctx: AuthContext,
  ): Promise<RedemptionPlan | null> {
    return this.referrals.prepare({
      userId: user.id,
      email: user.email,
      talentConfirmedAt: user.role === "TALENT" ? user.roleConfirmedAt : null,
      referralCode: input.referralCode,
      deviceId: input.deviceId,
      ip: ctx.ip,
    });
  }

  /**
   * The write of POST /auth/role for a role not confirmed yet, inside the
   * caller's transaction. Also the role half of a round-4 sign-up
   * (createAccount), so both leave an account exactly alike.
   */
  private async confirmRoleInTx(
    tx: Prisma.TransactionClient,
    userId: string,
    input: RoleChoice,
    plan: RedemptionPlan | null,
  ): Promise<User> {
    // One role write per user at a time, reading inside the lock: a
    // TALENT+code call and a PRODUCER call (or two identical calls) can
    // no longer interleave their reads and writes.
    await lockUserForRoleWrite(tx, userId);
    if (input.role !== "TALENT") await this.referrals.releaseInTx(tx, userId);
    if (plan) await this.referrals.redeemInTx(tx, userId, plan);
    const fresh = await tx.user.findUniqueOrThrow({
      where: { id: userId },
      select: { roleConfirmedAt: true },
    });
    return tx.user.update({
      where: { id: userId },
      data: {
        role: input.role as UserRole,
        roleConfirmedAt: fresh.roleConfirmedAt ?? new Date(),
        // The account type must follow the role — a TALENT→PRODUCER switch
        // cannot keep ADULT_TALENT. When an old client omits the field,
        // write NULL rather than let the previous role's value survive;
        // NULL keeps the "repairable later" semantics of the backfill and
        // the fill-on-reconfirm branch above.
        accountType: input.accountType ?? null,
      },
    });
  }

  /**
   * Round 4: create an account for the password, Apple or Google sign-up.
   * The referral check of POST /auth/role runs first, with nothing written
   * (as applyRole runs it before its transaction: the check reads through
   * its own connections, so it must not run while a transaction holds one
   * — a burst of sign-ups would starve the pool). Then ONE transaction: the
   * user row with its TERMS + PRIVACY consent (as createUserWithConsent),
   * the linked identity when there is one, and the role write
   * (confirmRoleInTx) taking the seat — so a refused referral code leaves
   * nothing behind and the email stays free for the retry. Throws
   * CONSENT_VERSION_UNKNOWN, the referral refusals, and the raw unique
   * violation when the email (or the identity) was taken meanwhile: each
   * caller decides what that means.
   */
  async createAccount(account: NewAccount, ctx: AuthContext): Promise<User> {
    this.assertKnownConsentVersions(account.consent);
    const { consent } = account;
    const now = new Date();
    const choice: RoleChoice | null = account.role
      ? {
          role: account.role,
          accountType: ACCOUNT_TYPE_FOR_ROLE[account.role],
          referralCode: account.referralCode,
          deviceId: account.deviceId,
        }
      : null;
    // A new account: no row yet (no per-user bucket, no redemption, no
    // personal code of its own) and no confirmed talent role.
    const plan =
      choice?.role === "TALENT"
        ? await this.referrals.prepare({
            userId: null,
            email: account.email,
            talentConfirmedAt: null,
            referralCode: choice.referralCode,
            deviceId: choice.deviceId,
            ip: ctx.ip,
          })
        : null;
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email: account.email,
          emailVerifiedAt: account.emailVerified ? now : null,
          emailVerificationRequired: !account.emailVerified,
          passwordHash: account.passwordHash ?? null,
          // As otp/verify creates every account; confirmRoleInTx sets the role.
          role: "TALENT",
          locale: consent.locale,
          fullName: account.fullName ?? null,
          consents: { create: signupConsentRows(consent) },
          ...(account.identity
            ? {
                authIdentities: {
                  create: {
                    ...account.identity,
                    createdAt: now,
                    lastUsedAt: now,
                  },
                },
              }
            : {}),
        },
      });
      return choice ? this.confirmRoleInTx(tx, user.id, choice, plan) : user;
    });
  }

  /**
   * Round 4: the TokenPair of the password, Apple and Google doors — the
   * same pair otp/verify issues, with isNewAccount (true only when this call
   * created the account). With `sessionVersion` (a password login: the
   * version read with the hash it checked), the pair is issued only if the
   * account's sessions have not been ended since (SessionVersionChangedError
   * otherwise; token.service.ts).
   */
  async issueSession(
    user: User,
    ctx: AuthContext,
    isNewAccount: boolean,
    opts: {
      sessionVersion?: number;
      restored?: { readonly partly: boolean } | null;
    } = {},
  ): Promise<TokenPair> {
    const pair = await this.tokens.issuePair({
      userId: user.id,
      role: user.role,
      userAgent: ctx.userAgent,
      ip: ctx.ip,
      sessionVersion: opts.sessionVersion,
    });
    return {
      ...tokenPair(pair, user, this.guardianMinors.isOn()),
      isNewAccount,
      // Update 5: this sign-in brought a deleted account back.
      ...restoredFlags(opts.restored),
    };
  }

  /**
   * The first proof of the address (a login code here). Round 4, the
   * pre-account-takeover guard (AUTH-CONTRACT.md §3.4): whatever was attached
   * while the address was unproven may be someone else's, so in one write
   * the password is cleared, every Apple/Google identity whose email the
   * provider did not vouch for is unlinked, and the session version moves;
   * then every session of the account ends. The owner sets their own
   * password through "Forgot password".
   */
  private async proveEmail(user: User): Promise<User> {
    const proven = await this.prisma.$transaction((tx) =>
      proveAddressInTx(tx, user.id, { emailVerifiedAt: new Date() }),
    );
    await this.tokens.revokeAllSessionsForUser(user.id);
    return proven;
  }

  async refresh(
    input: RefreshInput,
    ctx: AuthContext = {},
  ): Promise<TokenPair> {
    const rotated = await this.tokens.rotate(input.refreshToken, ctx, {
      allowRoles: MOBILE_ROLES,
    });
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: rotated.userId },
    });

    return tokenPair(rotated, user, this.guardianMinors.isOn());
  }

  /**
   * The answers to a CORRECT code that sign nobody in. Neither consumes the
   * code, and both give back the attempt check() spent, so the app's
   * immediate retry with the same code works even at the attempt cap.
   */
  private async refuseWithoutConsuming(
    email: string,
    codeHash: string,
    existing: FinishedAccountCandidate | null,
    signup: OtpVerifyInput["signup"],
  ): Promise<void> {
    // An address with no account never gets one silently: the app must come
    // back with name + consent, and that retry needs no new email.
    // Round 4 set 2 (§1.2): "no account" is what email/status calls
    // `exists: false` — no row, or a half-made row (no live profile for its
    // role), which then completes sign-up with the signup block as before.
    // A deleted row is not asked to sign up: it goes on to ACCOUNT_LOCKED.
    // §1.3: the code is also held open for the sign-up screens.
    const noAccount =
      !existing || (existing.deletedAt === null && !accountExists(existing));
    if (noAccount && !signup) {
      await this.otp.release(email, codeHash);
      await this.otp.holdForSignup(email, codeHash);
      throw new SignupRequiredError(
        "Signup required",
        "No account uses this email yet. Accept the terms to create one.",
      );
    }

    // Round 4 (A1): a signup on a finished account (see finished-account.ts)
    // is a mistake, not a login. Say so — only after the code check, so no
    // one can probe which emails exist — and leave the account untouched:
    // the app offers "Sign in", which retries with the same code and no
    // signup block. Half-made rows, admins and locked accounts are not
    // finished and go on exactly as before.
    const finishedRole =
      existing && signup ? finishedAccountRole(existing) : null;
    if (finishedRole) {
      await this.otp.release(email, codeHash);
      throw new AccountExistsError(
        "Account exists",
        "This email already has an account. Sign in with the same code.",
        { role: finishedRole },
      );
    }
  }

  /** A role or account write: other refresh tokens end, then a new pair. */
  private async reissueFor(user: User, ctx: AuthContext): Promise<TokenPair> {
    await this.tokens.revokeAllForUser(user.id);
    return this.issueFor(user, ctx);
  }

  /** A new pair for the account as it is; other sessions are left alone. */
  private async issueFor(user: User, ctx: AuthContext): Promise<TokenPair> {
    const pair = await this.tokens.issuePair({
      userId: user.id,
      role: user.role,
      userAgent: ctx.userAgent,
      ip: ctx.ip,
    });
    return tokenPair(pair, user, this.guardianMinors.isOn());
  }

  /**
   * Create the account and its TERMS + PRIVACY consent rows in ONE write, so
   * an account can never exist without the consent it was created under.
   * Returns whether this call created it (QA P-12/T-31: the client tells a
   * real signup apart from a signup attempt on an existing address).
   */
  private async createUserWithConsent(
    email: string,
    signup: NonNullable<OtpVerifyInput["signup"]>,
  ): Promise<{ user: User; created: boolean }> {
    const { consent } = signup;
    try {
      const user = await this.prisma.user.create({
        data: {
          email,
          emailVerifiedAt: new Date(),
          role: "TALENT",
          locale: consent.locale,
          fullName: signup.fullName,
          consents: { create: signupConsentRows(consent) },
        },
      });
      return { user, created: true };
    } catch (err) {
      // Two verifies raced on a brand-new address: the loser reads the
      // winner's row and continues as an existing-account signup.
      if ((err as { code?: string }).code === "P2002") {
        const user = await this.prisma.user.findUnique({ where: { email } });
        if (user) return { user, created: false };
      }
      throw err;
    }
  }

  private assertKnownConsentVersions(consent: SignupConsentInput): void {
    for (const { doc, version } of signupConsents(consent)) {
      if (!isKnownConsentDocVersion(doc, version)) {
        throw new ConsentVersionUnknownError(
          "Unknown legal document version",
          `Version ${version} is not an accepted ${doc} version.`,
        );
      }
    }
  }

  /**
   * Signup block on an EXISTING row that is not an account yet: a half-made
   * sign-up (no live profile for its role), or the row a racing verify just
   * created. Nobody's account reaches here — a finished one gets
   * ACCOUNT_EXISTS, a deleted one ACCOUNT_LOCKED and an admin
   * ADMIN_AUTH_REQUIRED first — so this is someone filling in the sign-up
   * screens again, and what they typed now wins: the name and the consent's
   * language go onto the row, replacing whatever the abandoned attempt left.
   * Consent rows stay append-only: a fresh acceptance is recorded.
   * Returns the updated row, so the token pair reports the new locale.
   */
  private async applySignup(
    user: User,
    signup: NonNullable<OtpVerifyInput["signup"]>,
  ): Promise<User> {
    await this.users.recordConsent(
      user.id,
      signupConsents(signup.consent),
      signup.consent.locale,
    );
    return this.prisma.user.update({
      where: { id: user.id },
      data: { fullName: signup.fullName, locale: signup.consent.locale },
    });
  }
}

/**
 * Round 4, the pre-account-takeover guard (AUTH-CONTRACT.md §3.4), inside the
 * caller's transaction, wherever an account's address goes from unproven to
 * proven (a login code, a provider-verified Apple/Google link, a reset
 * link): unlink every Apple/Google identity whose email the provider did
 * not vouch for, and move the session version, so no session minted before
 * this write — by a refresh or a login already in flight included — lives
 * on (token.service.ts). `data` is the rest of the user write: the proof
 * itself, and the password change or removal. The caller then revokes every
 * session (revokeAllSessionsForUser).
 */
export async function proveAddressInTx(
  tx: Prisma.TransactionClient,
  userId: string,
  data: { emailVerifiedAt: Date; passwordHash?: string | null },
): Promise<User> {
  await tx.authIdentity.deleteMany({ where: { userId, emailVerified: false } });
  return tx.user.update({
    where: { id: userId },
    data: {
      emailVerifiedAt: data.emailVerifiedAt,
      passwordHash: data.passwordHash ?? null,
      sessionVersion: { increment: 1 },
    },
  });
}

export function toLoginLocale(locale: string | undefined): LoginLocale {
  return locale === "en" ? "en" : "ar";
}

/** POST /auth/account-type on an account typed differently. */
function accountTypeAlreadySet(
  current: UserRole | "GUARDIAN",
): AccountTypeAlreadySetError {
  return new AccountTypeAlreadySetError(
    "Account type already set",
    "This account already has a different type.",
    { type: current },
  );
}

/**
 * A mobile token answer: the pair and its user (session-user.ts).
 * `guardianMinors` (UX phase B7) is the switch, for the user's guardian flag.
 */
function tokenPair(
  pair: IssuedPair,
  user: User,
  guardianMinors: boolean,
): TokenPair {
  return {
    accessToken: pair.accessToken,
    refreshToken: pair.refreshToken,
    expiresIn: pair.expiresIn,
    user: toTokenUser(user, pair.typePending, guardianMinors),
  };
}

/**
 * The UserConsent rows a sign-up's consent block records: TERMS and PRIVACY,
 * and (UX phase B1) the age confirmation tick when the app sent it.
 */
function signupConsents(
  consent: SignupConsentInput,
): Array<{ doc: ConsentDoc; version: string }> {
  return [
    { doc: "TERMS", version: consent.termsVersion },
    { doc: "PRIVACY", version: consent.privacyVersion },
    ...(consent.ageConfirmationVersion
      ? [
          {
            doc: SIGNUP_AGE_CONFIRMATION_DOC,
            version: consent.ageConfirmationVersion,
          },
        ]
      : []),
  ];
}

function signupConsentRows(
  consent: SignupConsentInput,
): Array<{ doc: ConsentDoc; version: string; locale: string }> {
  return signupConsents(consent).map((row) => ({
    ...row,
    locale: consent.locale,
  }));
}

/**
 * Update 5: a deleted account still inside its restore window counts as an
 * account for email/status and the code email's copy, so the app takes the
 * sign-in path, whose code restores it. Only one that was finished before
 * (its profile went down with it).
 */
function isRestorableAccount(
  user: (FinishedAccountCandidate & { readonly erasedAt: Date | null }) | null,
  now: Date,
): boolean {
  if (!user || !isRestorable(user, now)) return false;
  const profile =
    user.role === "TALENT"
      ? user.talentProfile
      : user.role === "PRODUCER"
        ? user.producerProfile
        : null;
  return (
    profile !== null &&
    profile !== undefined &&
    profile.deletedAt?.getTime() === user.deletedAt?.getTime()
  );
}
