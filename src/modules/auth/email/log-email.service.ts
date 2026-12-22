import { Injectable, Logger } from "@nestjs/common";

import type {
  AccountCodeEmail,
  EmailPort,
  LoginCodeEmail,
  ProjectInviteEmail,
} from "../ports/email.port";

import { redactEmail } from "./redact-email";

// Development and test adapter: logs the code instead of sending it, so a
// local run needs no Resend key. env.schema refuses it in production.
// An account code (UX phase B1: password reset, email verification) is never
// logged, here either: a reset code with the address sets a password. Only
// that one would have been sent; locally, OTP_DEV_FIXED_CODE stands in for it
// (AccountCodeService), or read it from a test's capturing port.
@Injectable()
export class LogEmailService implements EmailPort {
  private readonly logger = new Logger(LogEmailService.name);

  async sendLoginCode(message: LoginCodeEmail): Promise<void> {
    this.logger.log(
      `[log-email] ${message.purpose ?? "SIGN_IN"} code for ${redactEmail(message.to)} (${message.locale}) = ${message.code}`,
    );
  }

  async sendAccountCode(message: AccountCodeEmail): Promise<void> {
    this.logger.log(
      `[log-email] ${message.purpose} code for ${redactEmail(message.to)} (${message.locale}); code withheld from the log`,
    );
  }

  async sendProjectInvite(message: ProjectInviteEmail): Promise<void> {
    this.logger.log(
      `[log-email] project team invite (${message.permission}) for ${redactEmail(message.to)} (${message.locale})`,
    );
  }
}
