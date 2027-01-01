import { Injectable } from "@nestjs/common";
import type { User } from "@prisma/client";

import {
  type AppleSignInInput,
  type GoogleSignInInput,
  type TokenPair,
} from "@shared";
import { SafeNameField } from "@shared";

import { ValidationError } from "../../../common/errors/app-error";
import {
  AccountLockedError,
  AccountNotFoundError,
  EmailInUseError,
  SocialEmailUnverifiedError,
} from "../../../common/errors/domain-errors";
import { isUniqueViolation } from "../../../common/errors/prisma-errors";
import { rateLimitIpKey } from "../../../common/net/rate-limit-ip-key";
import { PrismaService } from "../../../infra/prisma/prisma.service";
import { consumeAuthRateLimit } from "../auth-rate-limit";
import {
  AuthService,
  proveAddressInTx,
  type AuthContext,
} from "../auth.service";
import { RATE_LIMIT_SCOPES } from "../otp/otp.constants";
import { SOCIAL_PER_IP_PER_HOUR } from "../password/password.constants";
import { TokenService } from "../tokens/token.service";

import {
  SocialTokenVerifier,
  type VerifiedIdentity,
} from "./social-token-verifier";
import { AppleRevocationService } from "../apple/apple-revocation.service";

/** The fields both social doors share. */
type SocialRequest = Pick<
  AppleSignInInput,
  "intent" | "role" | "referralCode" | "deviceId" | "consent"
>;

const FullName = SafeNameField(2, 120);

// =============================================================================
// Sign in with Apple / Google (round 4, AUTH-CONTRACT.md).
// -----------------------------------------------------------------------------
// After the token is verified (SocialTokenVerifier), the account is found:
//   1. by the linked identity (provider, sub) — the email plays no part;
//   2. else the token must carry an email the provider vouches for (Apple:
//      email_verified; Google: email_verified for an @gmail.com address or
//      a matching Workspace hd). If it does not, 409
//      SOCIAL_EMAIL_UNVERIFIED for both intents: nothing is looked up,
//      linked or created — an account made from an address nobody proved
//      would be the squatter's, not the mailbox owner's (security review,
//      AUTH-CONTRACT.md §3.6). The app sends the user to email sign-in;
//   3. by that email: the identity is linked silently (owner decision c).
//      Linking to an account whose own address was never proven (a password
//      sign-up that never confirmed) is the pre-account-takeover guard: the
//      provider proved the mailbox and whoever set the password may not own
//      it, so the password and any unverified identity are removed, every
//      session ends and the address is marked proven before signing in;
//   4. else nobody: "signin" → 404 ACCOUNT_NOT_FOUND; "signup" creates the
//      account (consent required; with `role` typed, referral as POST
//      /auth/role; UX phase B1: without it, with no type yet), proven from
//      the start, unless the address is an admin's → 409 EMAIL_IN_USE.
// Admins are never found, linked or signed in here. A deleted account found
// by 1 or 3 answers ACCOUNT_LOCKED (the token proved the person, as a code
// does on the code door) and is not touched. Suspended accounts sign in, as
// on the code door. Sign-up on an existing account signs in and ignores the
// role, referral and consent it sent.
// Signing in to (or linking) an existing account by 1 or 3 never changes its
// role, accountType, referral attachment or fullName. The one exception:
// Apple's first-time name fills a fullName that is null. (The takeover guard
// of 3 changes only the password, unverified identities, the sessions and
// emailVerifiedAt.)
// =============================================================================

@Injectable()
export class SocialAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly tokens: TokenService,
    private readonly verifier: SocialTokenVerifier,
    // Sign in with Apple disconnect: keeps the token revoked on deletion.
    private readonly appleTokens: AppleRevocationService,
  ) {}

  async apple(
    input: AppleSignInInput,
    ctx: AuthContext = {},
  ): Promise<TokenPair> {
    await this.limitIp(ctx);
    const identity = await this.verifier.verifyApple(
      input.identityToken,
      input.rawNonce,
    );
    const session = await this.signIn(
      identity,
      input,
      appleFullName(input.fullName),
      ctx,
    );
    // Best-effort and after the sign-in: never fails or changes it.
    await this.appleTokens.rememberFromCode(
      identity.subject,
      identity.audience,
      input.authorizationCode,
    );
    return session;
  }

  async google(
    input: GoogleSignInInput,
    ctx: AuthContext = {},
  ): Promise<TokenPair> {
    await this.limitIp(ctx);
    const identity = await this.verifier.verifyGoogle(
      input.idToken,
      input.rawNonce,
    );
    return this.signIn(identity, input, null, ctx);
  }

  private async signIn(
    identity: VerifiedIdentity,
    input: SocialRequest,
    fullName: string | null,
    ctx: AuthContext,
  ): Promise<TokenPair> {
    try {
      return await this.resolve(identity, input, fullName, ctx);
    } catch (err) {
      // A parallel request linked or created the same identity, or took the
      // address, first: look again, once — it now finds what the winner made.
      if (!isUniqueViolation(err)) throw err;
      return this.resolve(identity, input, fullName, ctx);
    }
  }

  private async resolve(
    identity: VerifiedIdentity,
    input: SocialRequest,
    fullName: string | null,
    ctx: AuthContext,
  ): Promise<TokenPair> {
    const now = new Date();

    // 1. The linked identity.
    const linked = await this.prisma.authIdentity.findUnique({
      where: {
        provider_subject: {
          provider: identity.provider,
          subject: identity.subject,
        },
      },
      include: { user: true },
    });
    if (linked && linked.user.role === "ADMIN") throw this.noAccount(input);
    if (linked) {
      // Update 5: within the 30 days after a deletion this restores it;
      // past it, ACCOUNT_LOCKED as before.
      const restored =
        linked.user.deletedAt !== null
          ? await this.auth.restoreOrLock(linked.user, accountLocked)
          : null;
      const owner = restored?.user ?? linked.user;
      await this.prisma.authIdentity.update({
        where: { id: linked.id },
        data: {
          lastUsedAt: now,
          email: identity.email,
          // Never downgraded: a vouched-for identity stays one (an unvouched
          // one would be dropped by the next proof of the address).
          emailVerified: linked.emailVerified || identity.emailVerified,
          isPrivateRelay: identity.isPrivateRelay,
        },
      });
      const user = await this.fillName(owner, fullName);
      return this.auth.issueSession(user, ctx, false, { restored });
    }

    // 2. Past here only an email the provider vouches for counts.
    if (!identity.email || !identity.emailVerified) throw emailUnverified();

    // 3. The provider-verified email.
    const byEmail = await this.prisma.user.findUnique({
      where: { email: identity.email },
    });
    if (byEmail && byEmail.role !== "ADMIN") {
      const restored =
        byEmail.deletedAt !== null
          ? await this.auth.restoreOrLock(byEmail, accountLocked)
          : null;
      const owner = restored?.user ?? byEmail;
      const user = await this.link(owner, identity, fullName, now);
      return this.auth.issueSession(user, ctx, false, { restored });
    }

    // 4. Nobody to sign in to.
    if (input.intent === "signin") throw this.noAccount(input);
    // The address is an admin's: this identity may not link to it.
    if (byEmail) throw emailInUse();
    if (!input.consent) {
      throw new ValidationError(
        "Request validation failed",
        "consent is required to create an account.",
        { field: "consent" },
      );
    }
    const user = await this.auth.createAccount(
      {
        email: identity.email,
        emailVerified: true,
        fullName,
        role: input.role,
        referralCode: input.referralCode,
        deviceId: input.deviceId,
        consent: input.consent,
        identity: {
          provider: identity.provider,
          subject: identity.subject,
          email: identity.email,
          emailVerified: true,
          isPrivateRelay: identity.isPrivateRelay,
        },
      },
      ctx,
    );
    return this.auth.issueSession(user, ctx, true);
  }

  /**
   * Link the identity (its email vouched for) to the existing account with
   * that email. An account whose address was never proven gets the takeover
   * guard (proveAddressInTx): password cleared, unverified identities
   * unlinked, session version moved, then every session ended, address
   * marked proven — the identity's createdAt and emailVerifiedAt are the
   * same instant, so the account then counts as Apple/Google only
   * (sign-in-methods.ts).
   */
  private async link(
    user: User,
    identity: VerifiedIdentity,
    fullName: string | null,
    now: Date,
  ): Promise<User> {
    const unproven = user.emailVerifiedAt === null;
    const linked = await this.prisma.$transaction(async (tx) => {
      const proven = unproven
        ? await proveAddressInTx(tx, user.id, { emailVerifiedAt: now })
        : user;
      await tx.authIdentity.create({
        data: {
          userId: user.id,
          provider: identity.provider,
          subject: identity.subject,
          email: identity.email,
          emailVerified: true,
          isPrivateRelay: identity.isPrivateRelay,
          createdAt: now,
          lastUsedAt: now,
        },
      });
      if (!fullName || proven.fullName) return proven;
      return tx.user.update({ where: { id: user.id }, data: { fullName } });
    });
    if (unproven) await this.tokens.revokeAllSessionsForUser(user.id);
    return linked;
  }

  /** Apple's first-time name fills an account that has none; never replaces. */
  private async fillName(user: User, fullName: string | null): Promise<User> {
    if (!fullName || user.fullName) return user;
    return this.prisma.user.update({
      where: { id: user.id },
      data: { fullName },
    });
  }

  private noAccount(input: SocialRequest): Error {
    if (input.intent === "signup") return emailInUse();
    return new AccountNotFoundError(
      "Account not found",
      "No account is linked to this sign-in. Create an account first.",
    );
  }

  private async limitIp(ctx: AuthContext): Promise<void> {
    if (!ctx.ip) return;
    await consumeAuthRateLimit(
      this.prisma,
      `${RATE_LIMIT_SCOPES.SOCIAL_IP}:${rateLimitIpKey(ctx.ip)}`,
      SOCIAL_PER_IP_PER_HOUR,
      new Date(),
      "Too many sign-in attempts; try again later",
    );
  }
}

/**
 * "Given Family" from Apple's name parts, or the name the app already joined,
 * sanitised as any name; else null.
 */
export function appleFullName(
  name: AppleSignInInput["fullName"],
): string | null {
  const joined =
    typeof name === "string"
      ? name.trim().replace(/\s+/g, " ")
      : [name?.givenName, name?.familyName]
          .map((part) => part?.trim())
          .filter(Boolean)
          .join(" ");
  if (!joined) return null;
  const parsed = FullName.safeParse(joined);
  return parsed.success ? parsed.data : null;
}

function emailInUse(): EmailInUseError {
  return new EmailInUseError(
    "Email in use",
    "An account already uses this email. Sign in with it instead.",
  );
}

function emailUnverified(): SocialEmailUnverifiedError {
  return new SocialEmailUnverifiedError(
    "Email not verified",
    "The sign-in provider does not vouch for this email address. Sign in with your email instead.",
  );
}

function accountLocked(): AccountLockedError {
  return new AccountLockedError(
    "Account locked",
    "This account was deleted and is locked. Contact support to restore it.",
  );
}
