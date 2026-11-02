import type { AppConfig } from "../../../config/env.schema";
import { AppConfigService } from "../../../config/config.service";
import {
  OtpExpiredError,
  OtpInvalidError,
  OtpTooManyAttemptsError,
} from "../../../common/errors/domain-errors";
import Redis from "ioredis";

import type { RedisService } from "../../../infra/redis/redis.service";
import type { SmsPort } from "../ports/sms.port";

import { OtpService } from "./otp.service";

// Real Redis, not a shim: the guarantees under test (an atomic attempt
// counter, a single-use code) only exist inside Redis, so a JS fake would
// prove nothing. Same index the integration suite uses unless overridden.
const TEST_REDIS_URL =
  process.env.TEST_REDIS_URL ?? "redis://localhost:6379/15";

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
  let client: Redis;
  let phone: string;
  let seq = 0;

  beforeAll(() => {
    client = new Redis(TEST_REDIS_URL, { maxRetriesPerRequest: 3 });
  });

  afterAll(async () => {
    await client.quit();
  });

  beforeEach(() => {
    // A fresh number per test keeps the keys disjoint from any other run
    // sharing this Redis index.
    seq += 1;
    phone = `+2010${String(process.pid).slice(-4).padStart(4, "0")}${String(seq).padStart(4, "0")}`;
  });

  afterEach(async () => {
    await client.del(`otp:${phone}`, `otp:rl:${phone}`);
  });

  function makeService(configOverrides: Partial<AppConfig["otp"]> = {}): {
    service: OtpService;
    sms: jest.Mocked<SmsPort>;
  } {
    const sms: jest.Mocked<SmsPort> = {
      sendOtp: jest.fn(async (_phone: string, _code: string) => undefined),
    };
    const redisService = {
      getClient: () => client,
    } as unknown as RedisService;
    const service = new OtpService(
      redisService,
      makeConfig(configOverrides),
      sms,
    );
    return { service, sms };
  }

  async function requestCode(service: OtpService, sms: jest.Mocked<SmsPort>) {
    await service.request(phone);
    const correct = (sms.sendOtp.mock.calls[0] as [string, string])[1];
    const wrong = correct === "000000" ? "000001" : "000000";
    return { correct, wrong };
  }

  it("requests an OTP, stores it with the TTL, and sends it via SMS", async () => {
    const { service, sms } = makeService();

    await service.request(phone);

    expect(sms.sendOtp).toHaveBeenCalledTimes(1);
    const [sentPhone, sentCode] = sms.sendOtp.mock.calls[0];
    expect(sentPhone).toBe(phone);
    expect(sentCode).toMatch(/^\d{6}$/);
    const ttl = await client.ttl(`otp:${phone}`);
    expect(ttl).toBeGreaterThan(290);
    expect(ttl).toBeLessThanOrEqual(300);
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
    const { service, sms } = makeService();
    const { correct } = await requestCode(service, sms);

    await service.verify(phone, correct);

    expect(await client.exists(`otp:${phone}`)).toBe(0);
  });

  it("throws OtpExpiredError when no OTP is stored", async () => {
    const { service } = makeService();
    await expect(service.verify(phone, "123456")).rejects.toBeInstanceOf(
      OtpExpiredError,
    );
  });

  it("increments attempts, keeps the TTL and throws OtpInvalidError on a wrong code", async () => {
    const { service, sms } = makeService();
    const { wrong } = await requestCode(service, sms);

    await expect(service.verify(phone, wrong)).rejects.toBeInstanceOf(
      OtpInvalidError,
    );

    const stored = JSON.parse((await client.get(`otp:${phone}`)) as string) as {
      attempts: number;
    };
    expect(stored.attempts).toBe(1);
    expect(await client.ttl(`otp:${phone}`)).toBeGreaterThan(0);
  });

  it("locks out after MAX_CODE_ATTEMPTS wrong codes", async () => {
    const { service, sms } = makeService();
    const { correct, wrong } = await requestCode(service, sms);

    for (let i = 0; i < 5; i++) {
      await expect(service.verify(phone, wrong)).rejects.toBeInstanceOf(
        OtpInvalidError,
      );
    }
    await expect(service.verify(phone, correct)).rejects.toBeInstanceOf(
      OtpTooManyAttemptsError,
    );
  });

  // QA 2026-11-02 P0: the counter was read-then-write, so parallel guesses
  // all read attempts=0 and 25-30 of them were evaluated against the code.
  it("evaluates at most MAX_CODE_ATTEMPTS of 30 parallel wrong guesses", async () => {
    const { service, sms } = makeService();
    const { correct, wrong } = await requestCode(service, sms);

    const results = await Promise.allSettled(
      Array.from({ length: 30 }, () => service.verify(phone, wrong)),
    );
    const invalid = results.filter(
      (r) => r.status === "rejected" && r.reason instanceof OtpInvalidError,
    );
    expect(invalid).toHaveLength(5);

    await expect(service.verify(phone, correct)).rejects.toBeInstanceOf(
      OtpExpiredError,
    );
  });

  it("accepts a correct code exactly once under parallel verifies", async () => {
    const { service, sms } = makeService();
    const { correct } = await requestCode(service, sms);

    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => service.verify(phone, correct)),
    );

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(
      results.every(
        (r) => r.status === "fulfilled" || r.reason instanceof OtpExpiredError,
      ),
    ).toBe(true);
  });
});
