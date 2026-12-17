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
} from "../../../common/errors/domain-errors";
import { isUniqueViolation } from "../../../common/errors/prisma-errors";
import { rateLimitIpKey } from "../../../common/net/rate-limit-ip-key";
import { PrismaService } from "../../../infra/prisma/prisma.service";
import { consumeAuthRateLimit } from "../auth-rate-limit";
import { AuthService, type AuthContext } from "../auth.service";
import { RATE_LIMIT_SCOPES } from "../otp/otp.constants";
import { SOCIAL_PER_IP_PER_HOUR } from "../password/password.constants";
import { TokenService } from "../tokens/token.service";

import {
  SocialTokenVerifier,
  type VerifiedIdentity,
} from "./social-token-verifier";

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
//   2. else by the token's email, ONLY when the provider vouches for it
//      (email_verified): the identity is linked silently (owner decision c).
//      Linking to an account whose own address was never proven (a password
//      sign-up that never confirmed) is the pre-account-takeover guard: the
//      provider proved the mailbox and whoever set the password may not own
//      it, so the password is cleared, every session ends and the address is
//      marked proven before signing in.
//   3. else nobody: "signin" → 404 ACCOUNT_NOT_FOUND; "signup" creates the
//      account (role + consent required, referral as POST /auth/role), unless
//      the address is taken by an account it may not link to (unverified
//      email, an admin) → 409 EMAIL_IN_USE.
// Admins are never found, linked or signed in here. A deleted account found
// by 1 or 2 answers ACCOUNT_LOCKED (the token proved the person, as a code
// does on the code door) and is not touched. Suspended accounts sign in, as
// on the code door. Sign-up on an existing account signs in and ignores the
// role, referral and consent it sent.
// Signing in to (or linking) an existing account by 1 or 2 never changes its
// role, accountType, referral attachment or fullName. The one exception:
// Apple's first-time name fills a fullName that is null. (The takeover guard
// of 2 changes only the password, the sessions and emailVerifiedAt.)
// =============================================================================

@Injectable()
export class SocialAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly tokens: TokenService,
    private readonly verifier: SocialTokenVerifier,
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
    return this.signIn(identity, input, appleFullName(input.fullName), ctx);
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
      if (linked.user.deletedAt) throw accountLocked();
      await this.prisma.authIdentity.update({
        where: { id: linked.id },
        data: {
          lastUsedAt: now,
          email: identity.email,
          emailVerified: identity.emailVerified,
          isPrivateRelay: identity.isPrivateRelay,
        },
      });
      const user = await this.fillName(linked.user, fullName);
      return this.auth.issueSession(user, ctx, false);
    }

    // 2. The provider-verified email.
    const byEmail = identity.email
      ? await this.prisma.user.findUnique({ where: { email: identity.email } })
      : null;
    if (byEmail && byEmail.role !== "ADMIN" && identity.emailVerified) {
      if (byEmail.deletedAt) throw accountLocked();
      const user = await this.link(byEmail, identity, fullName, now);
      return this.auth.issueSession(user, ctx, false);
    }

    // 3. Nobody to sign in to.
    if (input.intent === "signin") throw this.noAccount(input);
    // The address belongs to an account this identity may not link to.
    if (byEmail) throw emailInUse();
    if (!identity.email) {
      throw new ValidationError(
        "Request validation failed",
        "The sign-in provider shared no email address; allow the email scope.",
        { field: "email" },
      );
    }
    if (!input.role || !input.consent) {
      throw new ValidationError(
        "Request validation failed",
        "role and consent are required to create an account.",
        { field: !input.role ? "role" : "consent" },
      );
    }
    const user = await this.auth.createAccount(
      {
        email: identity.email,
        emailVerified: identity.emailVerified,
        fullName,
        role: input.role,
        referralCode: input.referralCode,
        deviceId: input.deviceId,
        consent: input.consent,
        identity: {
          provider: identity.provider,
          subject: identity.subject,
          email: identity.email,
          emailVerified: identity.emailVerified,
          isPrivateRelay: identity.isPrivateRelay,
        },
      },
      ctx,
    );
    return this.auth.issueSession(user, ctx, true);
  }

  /**
   * Link the identity to an existing account found by a provider-verified
   * email. An account whose address was never proven gets the takeover
   * guard: password cleared, sessions ended, address marked proven — the
   * identity's createdAt and emailVerifiedAt are the same instant, so the
   * account then counts as Apple/Google only (sign-in-methods.ts).
   */
  private async link(
    user: User,
    identity: VerifiedIdentity,
    fullName: string | null,
    now: Date,
  ): Promise<User> {
    const unproven = user.emailVerifiedAt === null;
    const linked = await this.prisma.$transaction(async (tx) => {
      await tx.authIdentity.create({
        data: {
          userId: user.id,
          provider: identity.provider,
          subject: identity.subject,
          email: identity.email,
          emailVerified: identity.emailVerified,
          isPrivateRelay: identity.isPrivateRelay,
          createdAt: now,
          lastUsedAt: now,
        },
      });
      return tx.user.update({
        where: { id: user.id },
        data: {
          ...(unproven ? { emailVerifiedAt: now, passwordHash: null } : {}),
          ...(fullName && !user.fullName ? { fullName } : {}),
        },
      });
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

/** "Given Family" from Apple's name parts, sanitised as any name; else null. */
export function appleFullName(
  name: AppleSignInInput["fullName"],
): string | null {
  const joined = [name?.givenName, name?.familyName]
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

function accountLocked(): AccountLockedError {
  return new AccountLockedError(
    "Account locked",
    "This account was deleted and is locked. Contact support to restore it.",
  );
}
