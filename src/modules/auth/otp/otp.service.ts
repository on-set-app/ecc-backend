import { randomInt, createHmac } from "node:crypto";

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

const VERIFY_OUTCOME = {
  OK: "OK",
  EXPIRED: "EXPIRED",
  TOO_MANY: "TOO_MANY",
  INVALID: "INVALID",
} as const;

type VerifyOutcome = (typeof VERIFY_OUTCOME)[keyof typeof VERIFY_OUTCOME];

// KEYS[1] = otp:<phone>, ARGV[1] = HMAC of the candidate, ARGV[2] = cap.
// Comparing HMACs with == is fine here: the candidate is hashed with a
// server secret before it arrives, so the comparison time says nothing
// about the stored code.
const VERIFY_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
if not raw then return '${VERIFY_OUTCOME.EXPIRED}' end
local stored = cjson.decode(raw)
if stored.attempts >= tonumber(ARGV[2]) then
  redis.call('DEL', KEYS[1])
  return '${VERIFY_OUTCOME.TOO_MANY}'
end
if stored.hash == ARGV[1] then
  redis.call('DEL', KEYS[1])
  return '${VERIFY_OUTCOME.OK}'
end
stored.attempts = stored.attempts + 1
redis.call('SET', KEYS[1], cjson.encode(stored), 'KEEPTTL')
return '${VERIFY_OUTCOME.INVALID}'
`;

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

  /**
   * Check a code in ONE Redis round trip.
   *
   * QA 2026-11-02 (P0): this used to GET the entry, compare in Node and SET
   * attempts+1. Parallel guesses all read the same count, so 25-30 wrong
   * codes were evaluated against a 5-attempt cap, and parallel correct codes
   * each passed and each minted tokens. The script runs atomically inside
   * Redis: every call sees the count the previous one wrote, and a correct
   * code is deleted in the same step that accepts it, so it is single-use.
   */
  async verify(phone: string, code: string): Promise<void> {
    const outcome = (await this.redis
      .getClient()
      .eval(
        VERIFY_SCRIPT,
        1,
        this.codeKey(phone),
        this.hash(code),
        String(MAX_CODE_ATTEMPTS),
      )) as VerifyOutcome;

    switch (outcome) {
      case VERIFY_OUTCOME.OK:
        return;
      case VERIFY_OUTCOME.EXPIRED:
        throw new OtpExpiredError("OTP expired or not requested");
      case VERIFY_OUTCOME.TOO_MANY:
        throw new OtpTooManyAttemptsError(
          "Too many OTP attempts for this code",
        );
      default:
        throw new OtpInvalidError("Incorrect OTP code");
    }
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

  private codeKey(phone: string): string {
    return `otp:${phone}`;
  }

  private rateLimitKey(phone: string): string {
    return `otp:rl:${phone}`;
  }
}
