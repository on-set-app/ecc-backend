import type { AppConfig } from "../../../config/env.schema";
import { AppConfigService } from "../../../config/config.service";
import {
  OtpExpiredError,
  OtpInvalidError,
  OtpTooManyAttemptsError,
} from "../../../common/errors/domain-errors";
import type { RedisService } from "../../../infra/redis/redis.service";
import type { SmsPort } from "../ports/sms.port";

import { OtpService } from "./otp.service";

type RedisShim = {
  store: Map<string, string>;
  ttls: Map<string, number>;
  get: jest.Mock;
  set: jest.Mock;
  del: jest.Mock;
  incr: jest.Mock;
  expire: jest.Mock;
  ttl: jest.Mock;
};

function makeRedis(): RedisShim {
  const store = new Map<string, string>();
  const ttls = new Map<string, number>();

  return {
    store,
    ttls,
    get: jest.fn(async (key: string) => store.get(key) ?? null),
    set: jest.fn(
      async (
        key: string,
        value: string,
        _mode?: string,
        ttl?: number,
        setFlag?: string,
      ) => {
        if (setFlag === "NX" && store.has(key)) return null;
        store.set(key, value);
        if (ttl !== undefined) ttls.set(key, ttl);
        return "OK";
      },
    ),
    del: jest.fn(async (key: string) => {
      const existed = store.delete(key);
      ttls.delete(key);
      return existed ? 1 : 0;
    }),
    incr: jest.fn(async (key: string) => {
      const current = Number.parseInt(store.get(key) ?? "0", 10);
      const next = current + 1;
      store.set(key, String(next));
      return next;
    }),
    expire: jest.fn(async (key: string, seconds: number) => {
      ttls.set(key, seconds);
      return 1;
    }),
    ttl: jest.fn(async (key: string) => ttls.get(key) ?? -1),
  };
}

function makeConfig(
  overrides: Partial<AppConfig["otp"]> = {},
): AppConfigService {
  const cfg: AppConfig = {
    env: "test",
    port: 3000,
    logLevel: "info",
    corsOrigins: [],
    sentryDsn: undefined,
    db: { url: "postgresql://test" },
    redis: { url: "redis://test" },
    auth: {
      accessSecret: "x".repeat(32),
      refreshSecret: "y".repeat(32),
      accessTtl: "15m",
      refreshTtl: "30d",
      adminAccessTtl: "10m",
      adminRefreshTtl: "12h",
    },
    sms: {
      provider: "stub",
      from: undefined,
      twilio: {
        accountSid: undefined,
        authToken: undefined,
        messagingServiceSid: undefined,
      },
    },
    media: {
      accountId: "a",
      accessKeyId: "b",
      secretAccessKey: "c",
      bucket: "d",
      publicBaseUrl: "https://cdn.test",
    },
    otp: {
      ttlSeconds: 300,
      maxPerHour: 3,
      hmacSecret: "o".repeat(32),
      devFixedCode: undefined,
      ...overrides,
    },
    plans: { producerProMonthlyEgp: null },
    support: { contactEmail: "support@test.local" },
    rateLimits: { searchPerHour: 120 },
  };
  return AppConfigService.fromValues(cfg);
}

describe("OtpService", () => {
  const phone = "+201000000000";

  function makeService(configOverrides: Partial<AppConfig["otp"]> = {}): {
    service: OtpService;
    redis: RedisShim;
    sms: jest.Mocked<SmsPort>;
  } {
    const redis = makeRedis();
    const sms: jest.Mocked<SmsPort> = {
      sendOtp: jest.fn(async (_phone: string, _code: string) => undefined),
    };
    const redisService = {
      getClient: () => redis,
    } as unknown as RedisService;
    const service = new OtpService(
      redisService,
      makeConfig(configOverrides),
      sms,
    );
    return { service, redis, sms };
  }

  it("requests an OTP, stores it, and sends it via SMS", async () => {
    const { service, redis, sms } = makeService();

    await service.request(phone);

    expect(sms.sendOtp).toHaveBeenCalledTimes(1);
    const [sentPhone, sentCode] = sms.sendOtp.mock.calls[0];
    expect(sentPhone).toBe(phone);
    expect(sentCode).toMatch(/^\d{6}$/);
    expect(redis.set).toHaveBeenCalledWith(
      `otp:${phone}`,
      expect.any(String),
      "EX",
      300,
    );
  });

  it("enforces hourly rate limit", async () => {
    const { service } = makeService({ maxPerHour: 2 });

    await service.request(phone);
    await service.request(phone);
    await expect(service.request(phone)).rejects.toBeInstanceOf(
      OtpTooManyAttemptsError,
    );
  });

  it("verifies the correct code and deletes the entry", async () => {
    const { service, redis, sms } = makeService();
    await service.request(phone);
    const code = (sms.sendOtp.mock.calls[0] as [string, string])[1];

    await service.verify(phone, code);

    expect(redis.store.has(`otp:${phone}`)).toBe(false);
  });

  it("throws OtpExpiredError when no OTP is stored", async () => {
    const { service } = makeService();
    await expect(service.verify(phone, "123456")).rejects.toBeInstanceOf(
      OtpExpiredError,
    );
  });

  it("increments attempts and throws OtpInvalidError on wrong code", async () => {
    const { service, redis } = makeService();
    await service.request(phone);

    await expect(service.verify(phone, "000000")).rejects.toBeInstanceOf(
      OtpInvalidError,
    );

    const stored = JSON.parse(redis.store.get(`otp:${phone}`) as string) as {
      attempts: number;
    };
    expect(stored.attempts).toBe(1);
  });

  it("locks out after MAX_CODE_ATTEMPTS wrong codes", async () => {
    const { service, sms } = makeService();
    await service.request(phone);
    const correct = (sms.sendOtp.mock.calls[0] as [string, string])[1];
    const wrong = correct === "000000" ? "000001" : "000000";

    for (let i = 0; i < 5; i++) {
      await expect(service.verify(phone, wrong)).rejects.toBeInstanceOf(
        OtpInvalidError,
      );
    }
    await expect(service.verify(phone, correct)).rejects.toBeInstanceOf(
      OtpTooManyAttemptsError,
    );
  });
});
