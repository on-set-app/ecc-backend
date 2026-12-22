import { Injectable } from "@nestjs/common";

import type { EmailVerifyResult } from "@shared";

import {
  EmailAlreadyVerifiedError,
  OtpExpiredError,
  OtpInvalidError,
  OtpResendCooldownError,
  OtpTooManyAttemptsError,
} from "../../../common/errors/domain-errors";
import { rateLimitIpKey } from "../../../common/net/rate-limit-ip-key";
import { PrismaService } from "../../../infra/prisma/prisma.service";
import {
  AUTH_RATE_LIMIT_DAY_WINDOW_SECONDS,
  consumeAuthRateLimit,
} from "../auth-rate-limit";
import { AuthService, toLoginLocale, type AuthContext } from "../auth.service";
import { RATE_LIMIT_SCOPES } from "../otp/otp.constants";
import { isEmailVerified } from "../session-user";
import { TokenService } from "../tokens/token.service";

import {
  VERIFY_CHECK_PER_IP_PER_HOUR,
  VERIFY_SEND_PER_IP_PER_HOUR,
  VERIFY_SEND_PER_USER_PER_DAY,
  VERIFY_SEND_PER_USER_PER_HOUR,
} from "./account-code.constants";
import { AccountCodeService } from "./account-code.service";

const TOO_MANY_SENDS = "Too many verification codes; try again later";
const TOO_MANY_CHECKS = "Too many verification attempts; try again later";

// =============================================================================
// UX phase B1 — a signed-in account proves its email address by code.
// -----------------------------------------------------------------------------
//   send  — emails a 6-digit code to the account's address (409
//           EMAIL_ALREADY_VERIFIED when it counts as verified; 429
//           OTP_RESEND_COOLDOWN inside the cooldown: the caller is signed
//           in, so naming the cooldown tells nothing new).
//   check — the code, once: sets emailVerifiedAt. Answers as otp/verify
//           does (OTP_INVALID, OTP_EXPIRED, OTP_TOO_MANY_ATTEMPTS); an
//           account that is already verified answers success without
//           looking at the code.
// The proof keeps the password (the person signed in with it has just proved
// the inbox) and, as every first proof, unlinks an Apple/Google identity the
// provider did not vouch for. When it does unlink one, it also ends every
// session, as proveAddressInTx does (whoever holds that identity may be
// signed in), and the answer carries a new session for the caller. Nothing
// else on the server waits for the proof (docs/ux-phase/B1-sign-in.md).
// =============================================================================

@Injectable()
export class EmailVerificationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly codes: AccountCodeService,
    private readonly auth: AuthService,
    private readonly tokens: TokenService,
  ) {}

  async send(userId: string, ctx: AuthContext = {}): Promise<void> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
    });
    if (isEmailVerified(user) || !user.email) {
      throw new EmailAlreadyVerifiedError(
        "Email already verified",
        "This account's email address needs no confirmation.",
      );
    }
    // A tap inside the cooldown spends no hourly budget.
    const left = await this.codes.cooldownLeft(userId, "EMAIL_VERIFICATION");
    if (left > 0) throw cooldown(left);

    const now = new Date();
    if (ctx.ip) {
      await consumeAuthRateLimit(
        this.prisma,
        `${RATE_LIMIT_SCOPES.VERIFY_SEND_IP}:${rateLimitIpKey(ctx.ip)}`,
        VERIFY_SEND_PER_IP_PER_HOUR,
        now,
        TOO_MANY_SENDS,
      );
    }
    await consumeAuthRateLimit(
      this.prisma,
      `${RATE_LIMIT_SCOPES.VERIFY_SEND_USER}:${userId}`,
      VERIFY_SEND_PER_USER_PER_HOUR,
      now,
      TOO_MANY_SENDS,
    );
    await consumeAuthRateLimit(
      this.prisma,
      `${RATE_LIMIT_SCOPES.VERIFY_SEND_USER_DAY}:${userId}`,
      VERIFY_SEND_PER_USER_PER_DAY,
      now,
      TOO_MANY_SENDS,
      AUTH_RATE_LIMIT_DAY_WINDOW_SECONDS,
    );

    const sent = await this.codes.send(
      { id: userId, email: user.email, locale: toLoginLocale(user.locale) },
      "EMAIL_VERIFICATION",
    );
    if (!sent.sent) throw cooldown(sent.retryAfterSeconds);
  }

  async check(
    userId: string,
    code: string,
    ctx: AuthContext = {},
  ): Promise<EmailVerifyResult> {
    if (ctx.ip) {
      await consumeAuthRateLimit(
        this.prisma,
        `${RATE_LIMIT_SCOPES.VERIFY_CHECK_IP}:${rateLimitIpKey(ctx.ip)}`,
        VERIFY_CHECK_PER_IP_PER_HOUR,
        new Date(),
        TOO_MANY_CHECKS,
      );
    }
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
    });
    if (isEmailVerified(user) || !user.email) return { emailVerified: true };

    const checked = await this.codes.check(
      { userId, address: user.email },
      "EMAIL_VERIFICATION",
      code,
    );
    if (!checked.ok) {
      if (checked.reason === "INVALID") {
        throw new OtpInvalidError("Incorrect verification code");
      }
      if (checked.reason === "TOO_MANY_ATTEMPTS") {
        throw new OtpTooManyAttemptsError(
          "Too many attempts for this code",
          "Ask for a new code.",
        );
      }
      throw codeExpired();
    }

    const proof = await this.prisma.$transaction(async (tx) => {
      const used = await this.codes.consume(
        tx,
        userId,
        "EMAIL_VERIFICATION",
        checked.codeHash,
      );
      if (!used) return null;
      // The pre-account-takeover guard of every first proof
      // (AUTH-CONTRACT.md §3.4): an Apple/Google identity the provider did
      // not vouch for may be someone else's. The password stays: whoever
      // holds this session set it and has now proved the inbox. Unlinking
      // one moves the session version in the same write, so no session
      // minted before it (a refresh in flight included) lives on.
      const unlinked = await tx.authIdentity.deleteMany({
        where: { userId, emailVerified: false },
      });
      await tx.user.updateMany({
        where: { id: userId, emailVerifiedAt: null },
        data: { emailVerifiedAt: new Date() },
      });
      const endsSessions = unlinked.count > 0;
      if (endsSessions) {
        await tx.user.update({
          where: { id: userId },
          data: { sessionVersion: { increment: 1 } },
        });
      }
      return { endsSessions };
    });
    if (proof?.endsSessions) {
      await this.tokens.revokeAllSessionsForUser(userId);
      const fresh = await this.prisma.user.findUniqueOrThrow({
        where: { id: userId },
      });
      const session = await this.auth.issueSession(fresh, ctx, false);
      return { emailVerified: true, session };
    }
    if (proof) return { emailVerified: true };

    // The code went between the check and its use: a parallel check with
    // the same code won (the address is verified), or a resend replaced it.
    const fresh = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
    });
    if (isEmailVerified(fresh)) return { emailVerified: true };
    throw codeExpired();
  }
}

function codeExpired(): OtpExpiredError {
  return new OtpExpiredError(
    "Verification code expired",
    "This code expired, was replaced or was not sent. Ask for a new one.",
  );
}

function cooldown(retryAfterSeconds: number): OtpResendCooldownError {
  return new OtpResendCooldownError(
    "Code sent recently",
    `A code was just sent. Try again in ${retryAfterSeconds} seconds.`,
    { retryAfterSeconds },
  );
}
