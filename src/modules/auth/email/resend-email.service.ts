import { Injectable, Logger } from "@nestjs/common";

import { AppConfigService } from "../../../config/config.service";
import type {
  EmailPort,
  LoginCodeEmail,
  PasswordResetEmail,
  ProjectInviteEmail,
} from "../ports/email.port";

import {
  renderLoginCodeEmail,
  type RenderedEmail,
} from "./login-code.template";
import { renderPasswordResetEmail } from "./password-reset.template";
import { renderProjectInviteEmail } from "./project-invite.template";
import { redactEmail } from "./redact-email";

// =============================================================================
// ResendEmailService — the production EmailPort (2026-11-02).
// -----------------------------------------------------------------------------
// One JSON POST to Resend's /emails. No SDK, same reasoning as the retired
// Twilio adapter: a single request does not justify a dependency. The data
// region (EU) is a property of the sending domain in the Resend dashboard,
// not of this URL. Failures throw so the request answers 5xx rather than
// tell the user a code is on its way.
// =============================================================================

export const RESEND_API_BASE = "https://api.resend.com";
const REQUEST_TIMEOUT_MS = 10_000;

@Injectable()
export class ResendEmailService implements EmailPort {
  private readonly logger = new Logger(ResendEmailService.name);

  constructor(private readonly config: AppConfigService) {}

  async sendLoginCode(message: LoginCodeEmail): Promise<void> {
    await this.send(message.to, renderLoginCodeEmail(message), "login code");
  }

  async sendPasswordReset(message: PasswordResetEmail): Promise<void> {
    // The rendered body carries the reset link: it goes to Resend only and
    // is never logged, not even on a refusal.
    await this.send(
      message.to,
      renderPasswordResetEmail(message),
      "password reset email",
    );
  }

  async sendProjectInvite(message: ProjectInviteEmail): Promise<void> {
    await this.send(
      message.to,
      renderProjectInviteEmail(message),
      "project team invite",
    );
  }

  private async send(
    to: string,
    mail: RenderedEmail,
    what: string,
  ): Promise<void> {
    const { resendApiKey, from } = this.config.email;
    if (!resendApiKey) {
      throw new Error("RESEND_API_KEY is not configured");
    }

    const response = await fetch(`${RESEND_API_BASE}/emails`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [to],
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      this.logger.error(
        `Resend refused the ${what} to ${redactEmail(to)}: ${response.status} ${detail.slice(0, 200)}`,
      );
      throw new Error(`Resend responded ${response.status}`);
    }
  }
}
