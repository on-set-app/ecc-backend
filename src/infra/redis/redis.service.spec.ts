import type { AppConfigService } from "../../config/config.service";

import { RedisService } from "./redis.service";

const mockRedisCtor = jest.fn();
jest.mock("ioredis", () => ({
  __esModule: true,
  default: jest.fn().mockImplementation((...args: unknown[]) => {
    mockRedisCtor(...args);
    return { on: jest.fn(), disconnect: jest.fn(), ping: jest.fn() };
  }),
}));

function configWith(url: string | undefined): AppConfigService {
  return { redis: { url } } as unknown as AppConfigService;
}

describe("RedisService", () => {
  beforeEach(() => mockRedisCtor.mockClear());

  it("opens no connection until a caller needs the client", async () => {
    const svc = new RedisService(configWith("redis://localhost:6379/7"));
    await svc.onModuleDestroy();
    expect(mockRedisCtor).not.toHaveBeenCalled();
  });

  it("creates one lazily-connecting client on first use", () => {
    const svc = new RedisService(configWith("redis://localhost:6379/7"));
    const first = svc.getClient();
    expect(svc.getClient()).toBe(first);
    expect(mockRedisCtor).toHaveBeenCalledTimes(1);
    expect(mockRedisCtor.mock.calls[0][1]).toMatchObject({ lazyConnect: true });
  });

  it("boots without REDIS_URL and fails clearly only when used", () => {
    const svc = new RedisService(configWith(undefined));
    expect(svc.isConfigured()).toBe(false);
    expect(() => svc.getClient()).toThrow(/REDIS_URL/);
  });
});
