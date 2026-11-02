import { Injectable, Logger } from "@nestjs/common";

import { AppConfigService } from "../../../config/config.service";
import type { SmsPort } from "../ports/sms.port";

// =============================================================================
// TwilioSmsService — the production SmsPort (decision C, 2026-09-15).
// -----------------------------------------------------------------------------
// One POST to the Messages resource with Basic auth. No SDK: the call is a
// single form-encoded request and the SDK would be the largest dependency
// in the tree. Delivery failures throw so OtpService can answer 5xx rather
// than tell the user a code is on its way.
// =============================================================================

export const TWILIO_API_BASE = "https://api.twilio.com/2010-04-01";
const REQUEST_TIMEOUT_MS = 10_000;

export function otpMessageBody(code: string): string {
  // Bilingual on purpose: the SMS arrives before the app knows the locale.
  return `ON-SET code: ${code}\nرمز ON-SET: ${code}`;
}

@Injectable()
export class TwilioSmsService implements SmsPort {
  private readonly logger = new Logger(TwilioSmsService.name);

  constructor(private readonly config: AppConfigService) {}

  async sendOtp(phone: string, code: string): Promise<void> {
    const { accountSid, authToken, messagingServiceSid } =
      this.config.sms.twilio;
    if (!accountSid || !authToken) {
      throw new Error("Twilio credentials are not configured");
    }
    const form = new URLSearchParams({ To: phone, Body: otpMessageBody(code) });
    if (messagingServiceSid)
      form.set("MessagingServiceSid", messagingServiceSid);
    else if (this.config.sms.from) form.set("From", this.config.sms.from);
    else
      throw new Error(
        "Twilio sender is not configured (SMS_FROM or TWILIO_MESSAGING_SERVICE_SID)",
      );

    const response = await fetch(
      `${TWILIO_API_BASE}/Accounts/${accountSid}/Messages.json`,
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString("base64")}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: form,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      this.logger.error(
        `Twilio refused the OTP to ${redact(phone)}: ${response.status} ${detail.slice(0, 200)}`,
      );
      throw new Error(`Twilio responded ${response.status}`);
    }
  }
}

function redact(phone: string): string {
  if (phone.length <= 4) return "***";
  return `${phone.slice(0, 3)}***${phone.slice(-2)}`;
}
