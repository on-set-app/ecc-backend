import { Injectable, Logger } from "@nestjs/common";

import type { EmailPort, LoginCodeEmail } from "../ports/email.port";

import { redactEmail } from "./redact-email";

// Development and test adapter: logs the code instead of sending it, so a
// local run needs no Resend key. env.schema refuses it in production.
@Injectable()
export class LogEmailService implements EmailPort {
  private readonly logger = new Logger(LogEmailService.name);

  async sendLoginCode(message: LoginCodeEmail): Promise<void> {
    this.logger.log(
      `[log-email] ${message.purpose ?? "SIGN_IN"} code for ${redactEmail(message.to)} (${message.locale}) = ${message.code}`,
    );
  }
}
