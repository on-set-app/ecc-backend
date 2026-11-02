import type { LoginLocale } from "@shared";

export const EMAIL_PORT = Symbol("EmailPort");

export interface LoginCodeEmail {
  readonly to: string;
  readonly code: string;
  /** Language of the email: the account's saved locale, or the requester's. */
  readonly locale: LoginLocale;
  readonly expiresInMinutes: number;
}

export interface EmailPort {
  /** Deliver a login code. Throws when delivery is refused. */
  sendLoginCode(message: LoginCodeEmail): Promise<void>;
}
