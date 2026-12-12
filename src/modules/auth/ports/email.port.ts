import type { LoginLocale } from "@shared";

export const EMAIL_PORT = Symbol("EmailPort");

/**
 * Round 4 set 2: which copy the code email uses. SIGN_IN when the address
 * already has an account (a finished one, or an admin — what
 * POST /auth/email/status calls `exists`); SIGN_UP otherwise. The code itself
 * and how it is verified are the same either way.
 */
export type LoginCodePurpose = "SIGN_IN" | "SIGN_UP";

export interface LoginCodeEmail {
  readonly to: string;
  readonly code: string;
  /** Language of the email: the account's saved locale, or the requester's. */
  readonly locale: LoginLocale;
  readonly expiresInMinutes: number;
  /** Sign-in copy when omitted. */
  readonly purpose?: LoginCodePurpose;
}

export interface EmailPort {
  /** Deliver a login code. Throws when delivery is refused. */
  sendLoginCode(message: LoginCodeEmail): Promise<void>;
}
