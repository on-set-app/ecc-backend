import { Injectable, Logger } from "@nestjs/common";

import type { SmsPort } from "../ports/sms.port";

@Injectable()
export class StubSmsService implements SmsPort {
  private readonly logger = new Logger(StubSmsService.name);

  async sendOtp(phone: string, code: string): Promise<void> {
    this.logger.log(`[stub-sms] OTP for ${redact(phone)} = ${code}`);
  }
}

function redact(phone: string): string {
  if (phone.length <= 4) return "***";
  return `${phone.slice(0, 3)}***${phone.slice(-2)}`;
}
