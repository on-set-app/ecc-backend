import { Injectable, Logger } from "@nestjs/common";

import type {
  EmailPort,
  LoginCodeEmail,
  PasswordResetEmail,
  ProjectInviteEmail,
} from "../ports/email.port";

import { redactEmail } from "./redact-email";

// Development and test adapter: logs the code instead of sending it, so a
// local run needs no Resend key. env.schema refuses it in production.
// A password reset link is a sign-in credential and is never logged, here
// either: only that one would have been sent. Set RESEND_API_KEY (or read it
// from a test's capturing port) to follow the link locally.
@Injectable()
export class LogEmailService implements EmailPort {
  private readonly logger = new Logger(LogEmailService.name);

  async sendLoginCode(message: LoginCodeEmail): Promise<void> {
    this.logger.log(
      `[log-email] ${message.purpose ?? "SIGN_IN"} code for ${redactEmail(message.to)} (${message.locale}) = ${message.code}`,
    );
  }

  async sendPasswordReset(message: PasswordResetEmail): Promise<void> {
    this.logger.log(
      `[log-email] password reset link for ${redactEmail(message.to)} (${message.locale}); link withheld from the log`,
    );
  }

  async sendProjectInvite(message: ProjectInviteEmail): Promise<void> {
    this.logger.log(
      `[log-email] project team invite (${message.permission}) for ${redactEmail(message.to)} (${message.locale})`,
    );
  }
}
