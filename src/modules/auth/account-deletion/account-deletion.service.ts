import { Injectable } from "@nestjs/common";
import type { AuthIdentity, User } from "@prisma/client";

import {
  type AccountDeletionMethod,
  type DeleteAccountInput,
  type DeleteAccountResult,
} from "@shared";

import { NotFoundError } from "../../../common/errors/app-error";
import {
  AuthProviderNotConfiguredError,
  AuthProviderUnavailableError,
  OtpResendCooldownError,
  ReauthFailedError,
  ReauthMethodUnavailableError,
  SocialTokenInvalidError,
} from "../../../common/errors/domain-errors";
import { rateLimitIpKey } from "../../../common/net/rate-limit-ip-key";
import { PrismaService } from "../../../infra/prisma/prisma.service";
import { releaseAt, restorableUntil } from "../../users/account-hold";
import { UsersService } from "../../users/users.service";
import {
  AccountCodeService,
  type AccountCodeCheck,
} from "../account-code/account-code.service";
import {
  VERIFY_SEND_PER_IP_PER_HOUR,
  VERIFY_SEND_PER_USER_PER_HOUR,
} from "../account-code/account-code.constants";
import { consumeAuthRateLimit, refundAuthRateLimit } from "../auth-rate-limit";
import { toLoginLocale, type AuthContext } from "../auth.service";
import { RATE_LIMIT_SCOPES } from "../otp/otp.constants";
import { PasswordHasher } from "../password/password-hasher";
import { LOGIN_FAILURES_PER_EMAIL_PER_HOUR } from "../password/password.constants";
import {
  SocialTokenVerifier,
  type VerifiedIdentity,
} from "../social/social-token-verifier";

const TOO_MANY_FAILURES = "Too many confirmation attempts; try again later";
const TOO_MANY_SENDS = "Too many deletion codes; try again later";

type Account = User & {
  authIdentities: Pick<AuthIdentity, "provider" | "subject">[];
};

// =============================================================================
// Update 5 — "delete my account" asks the owner to prove it first.
// -----------------------------------------------------------------------------
//   GET  /v1/me/deletion       → the ways this account can confirm:
//          PASSWORD   when it has a password;
//          APPLE / GOOGLE for each linked identity;
//          EMAIL_CODE only when it has none of those (a code-only account).
//   POST /v1/me/deletion/code  → emails a 6-digit ACCOUNT_DELETION code
//          (EMAIL_CODE accounts only; cooldown and hourly limits as the
//          verification code).
//   POST /v1/me/deletion       → the proof, then the lock and the hold
//          (UsersService.softDeleteAccount); 200 { deletedAt,
//          restorableUntil (+30 days), releaseAt (+7 days) }.
//
// A wrong proof is 401 REAUTH_FAILED and counts against the account's
// failure budget exactly as a wrong password counts against a sign-in: the
// attempt takes a slot before it is checked and gives it back unless it
// failed (so a run of wrong guesses is refused with 429 before any is
// checked). An Apple or Google token must be valid AND name an identity
// linked to THIS account: someone else's token is a wrong proof. A method
// the account does not have is 400 REAUTH_METHOD_UNAVAILABLE. A suspended
// account is refused (403 ACCOUNT_SUSPENDED) before any proof is asked for.
// =============================================================================

@Injectable()
export class AccountDeletionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly hasher: PasswordHasher,
    private readonly verifier: SocialTokenVerifier,
    private readonly codes: AccountCodeService,
  ) {}

  async methods(userId: string): Promise<AccountDeletionMethod[]> {
    return deletionMethods(await this.account(userId));
  }

  async sendCode(userId: string, ctx: AuthContext = {}): Promise<void> {
    const user = await this.account(userId);
    if (!deletionMethods(user).includes("EMAIL_CODE") || !user.email) {
      throw unavailable(deletionMethods(user));
    }
    // A tap inside the cooldown spends no hourly budget.
    const left = await this.codes.cooldownLeft(userId, "ACCOUNT_DELETION");
    if (left > 0) throw cooldown(left);

    const now = new Date();
    if (ctx.ip) {
      await consumeAuthRateLimit(
        this.prisma,
        `${RATE_LIMIT_SCOPES.DELETE_SEND_IP}:${rateLimitIpKey(ctx.ip)}`,
        VERIFY_SEND_PER_IP_PER_HOUR,
        now,
        TOO_MANY_SENDS,
      );
    }
    await consumeAuthRateLimit(
      this.prisma,
      `${RATE_LIMIT_SCOPES.DELETE_SEND_USER}:${userId}`,
      VERIFY_SEND_PER_USER_PER_HOUR,
      now,
      TOO_MANY_SENDS,
    );
    const sent = await this.codes.send(
      { id: userId, email: user.email, locale: toLoginLocale(user.locale) },
      "ACCOUNT_DELETION",
    );
    if (!sent.sent) throw cooldown(sent.retryAfterSeconds);
  }

  async confirm(
    userId: string,
    input: DeleteAccountInput,
  ): Promise<DeleteAccountResult> {
    const user = await this.account(userId);
    this.users.assertMayDelete(user);
    const methods = deletionMethods(user);
    if (!methods.includes(input.method)) throw unavailable(methods);

    const failures = `${RATE_LIMIT_SCOPES.REAUTH_USER}:${userId}`;
    await consumeAuthRateLimit(
      this.prisma,
      failures,
      LOGIN_FAILURES_PER_EMAIL_PER_HOUR,
      new Date(),
      TOO_MANY_FAILURES,
    );
    const notAFailure = () => refundAuthRateLimit(this.prisma, failures);

    let codeHash: string | null = null;
    try {
      codeHash = await this.prove(user, input);
    } catch (err) {
      // Only a wrong proof is a failure; a provider outage or a busy
      // hasher checked nothing.
      if (!(err instanceof ReauthFailedError)) await notAFailure();
      throw err;
    }
    await notAFailure();

    const { deletedAt } = await this.users.softDeleteAccount(userId, {
      inTx: codeHash
        ? async (tx) => {
            // Single use, in the lock's transaction: of two deletions with
            // one code exactly one goes through.
            const used = await this.codes.consume(
              tx,
              userId,
              "ACCOUNT_DELETION",
              codeHash as string,
            );
            if (!used) throw reauthFailed();
          }
        : undefined,
    });
    return {
      deletedAt: deletedAt.toISOString(),
      restorableUntil: restorableUntil(deletedAt).toISOString(),
      releaseAt: releaseAt(deletedAt).toISOString(),
    };
  }

  /** The proof; a code's hash when the proof is a code (used up later). */
  private async prove(
    user: Account,
    input: DeleteAccountInput,
  ): Promise<string | null> {
    switch (input.method) {
      case "PASSWORD": {
        const ok = await this.hasher.verifyOrDummy(
          input.password,
          user.passwordHash,
        );
        if (!ok) throw reauthFailed();
        return null;
      }
      case "APPLE":
        this.assertOwnIdentity(
          user,
          await this.verified(() =>
            this.verifier.verifyApple(input.identityToken, input.rawNonce),
          ),
        );
        return null;
      case "GOOGLE":
        this.assertOwnIdentity(
          user,
          await this.verified(() =>
            this.verifier.verifyGoogle(input.idToken, input.rawNonce),
          ),
        );
        return null;
      case "EMAIL_CODE": {
        const checked: AccountCodeCheck = await this.codes.check(
          { userId: user.id, address: user.email as string },
          "ACCOUNT_DELETION",
          input.code,
        );
        if (!checked.ok) throw reauthFailed(checked.reason);
        return checked.codeHash;
      }
    }
  }

  /** An invalid token is a wrong proof; an outage is not. */
  private async verified(
    verify: () => Promise<VerifiedIdentity>,
  ): Promise<VerifiedIdentity> {
    try {
      return await verify();
    } catch (err) {
      if (
        err instanceof AuthProviderUnavailableError ||
        err instanceof AuthProviderNotConfiguredError
      ) {
        throw err;
      }
      if (err instanceof SocialTokenInvalidError) throw reauthFailed();
      throw err;
    }
  }

  private assertOwnIdentity(user: Account, identity: VerifiedIdentity): void {
    const own = user.authIdentities.some(
      (i) => i.provider === identity.provider && i.subject === identity.subject,
    );
    if (!own) throw reauthFailed();
  }

  private async account(userId: string): Promise<Account> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        authIdentities: { select: { provider: true, subject: true } },
      },
    });
    if (!user || user.deletedAt) throw new NotFoundError("User not found");
    return user;
  }
}

/** The confirmations an account offers, in the order the app lists them. */
export function deletionMethods(user: {
  readonly passwordHash: string | null;
  readonly email: string | null;
  readonly authIdentities: readonly { readonly provider: string }[];
}): AccountDeletionMethod[] {
  const methods: AccountDeletionMethod[] = [];
  if (user.passwordHash) methods.push("PASSWORD");
  if (user.authIdentities.some((i) => i.provider === "APPLE")) {
    methods.push("APPLE");
  }
  if (user.authIdentities.some((i) => i.provider === "GOOGLE")) {
    methods.push("GOOGLE");
  }
  if (methods.length === 0 && user.email) methods.push("EMAIL_CODE");
  return methods;
}

function reauthFailed(
  reason?: Exclude<AccountCodeCheck, { ok: true }>["reason"],
): ReauthFailedError {
  return new ReauthFailedError(
    reason && reason !== "INVALID" ? { reason } : {},
  );
}

function unavailable(
  methods: readonly AccountDeletionMethod[],
): ReauthMethodUnavailableError {
  return new ReauthMethodUnavailableError(
    "Confirmation method unavailable",
    "This account can't confirm that way. Use one of the listed methods.",
    { methods: [...methods] },
  );
}

function cooldown(retryAfterSeconds: number): OtpResendCooldownError {
  return new OtpResendCooldownError(
    "Code sent recently",
    `A code was just sent. Try again in ${retryAfterSeconds} seconds.`,
    { retryAfterSeconds },
  );
}
