import { randomInt, createHmac, timingSafeEqual } from "node:crypto";

import { Inject, Injectable, Logger } from "@nestjs/common";

import { AppConfigService } from "../../../config/config.service";
import {
  OtpExpiredError,
  OtpInvalidError,
  OtpTooManyAttemptsError,
} from "../../../common/errors/domain-errors";
import { RedisService } from "../../../infra/redis/redis.service";
import { SMS_PORT, type SmsPort } from "../ports/sms.port";

const MAX_CODE_ATTEMPTS = 5;

interface StoredOtp {
  hash: string;
  attempts: number;
}

@Injectable()
export class OtpService {
  private readonly logger = new Logger(OtpService.name);

  constructor(
    private readonly redis: RedisService,
    private readonly config: AppConfigService,
    @Inject(SMS_PORT) private readonly sms: SmsPort,
  ) {}

  async request(phone: string): Promise<void> {
    await this.enforceHourlyRateLimit(phone);

    const devCode = this.config.otp.devFixedCode;
    const code = devCode ?? this.generateCode();
    const payload: StoredOtp = { hash: this.hash(code), attempts: 0 };

    await this.redis
      .getClient()
      .set(
        this.codeKey(phone),
        JSON.stringify(payload),
        "EX",
        this.config.otp.ttlSeconds,
      );

    if (devCode) {
      this.logger.warn(
        `DEV OTP bypass active — fixed code ${devCode} accepted for ${phone}`,
      );
      return;
    }

    await this.sms.sendOtp(phone, code);
  }

  async verify(phone: string, code: string): Promise<void> {
    const client = this.redis.getClient();
    const raw = await client.get(this.codeKey(phone));
    if (!raw) {
      throw new OtpExpiredError("OTP expired or not requested");
    }

    const stored = JSON.parse(raw) as StoredOtp;

    if (stored.attempts >= MAX_CODE_ATTEMPTS) {
      await client.del(this.codeKey(phone));
      throw new OtpTooManyAttemptsError("Too many OTP attempts for this code");
    }

    if (!this.hashesEqual(stored.hash, this.hash(code))) {
      const next: StoredOtp = { ...stored, attempts: stored.attempts + 1 };
      const ttl = await client.ttl(this.codeKey(phone));
      await client.set(
        this.codeKey(phone),
        JSON.stringify(next),
        "EX",
        ttl > 0 ? ttl : this.config.otp.ttlSeconds,
      );
      throw new OtpInvalidError("Incorrect OTP code");
    }

    await client.del(this.codeKey(phone));
  }

  private async enforceHourlyRateLimit(phone: string): Promise<void> {
    const client = this.redis.getClient();
    const key = this.rateLimitKey(phone);
    const created = await client.set(key, "1", "EX", 3600, "NX");
    const count = created ? 1 : await client.incr(key);
    if (count > this.config.otp.maxPerHour) {
      throw new OtpTooManyAttemptsError(
        "Too many OTP requests; try again later",
      );
    }
  }

  private generateCode(): string {
    return randomInt(0, 1_000_000).toString().padStart(6, "0");
  }

  private hash(code: string): string {
    return createHmac("sha256", this.config.otp.hmacSecret)
      .update(code)
      .digest("hex");
  }

  private hashesEqual(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
  }

  private codeKey(phone: string): string {
    return `otp:${phone}`;
  }

  private rateLimitKey(phone: string): string {
    return `otp:rl:${phone}`;
  }
}
