import { CacheService } from "./cache.service";

describe("CacheService (in-process)", () => {
  let now = 1_000_000;
  const clock = () => now;

  beforeEach(() => {
    now = 1_000_000;
  });

  it("loads once, then serves the cached value until the TTL passes", async () => {
    const cache = new CacheService(clock);
    const loader = jest.fn().mockResolvedValue({ n: 1 });
    await expect(cache.getOrSet("k", 10, loader)).resolves.toEqual({ n: 1 });
    await expect(cache.getOrSet("k", 10, loader)).resolves.toEqual({ n: 1 });
    expect(loader).toHaveBeenCalledTimes(1);

    now += 10_001;
    await cache.getOrSet("k", 10, loader);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("caches null (a missing row) like any other value", async () => {
    const cache = new CacheService(clock);
    const loader = jest.fn().mockResolvedValue(null);
    await cache.getOrSet("k", 10, loader);
    await cache.getOrSet("k", 10, loader);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("invalidate() forces the next read to the loader", async () => {
    const cache = new CacheService(clock);
    const loader = jest.fn().mockResolvedValue(1);
    await cache.getOrSet("a", 10, loader);
    await cache.invalidate("a", "unknown");
    await cache.getOrSet("a", 10, loader);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("does not cache a failed load", async () => {
    const cache = new CacheService(clock);
    const loader = jest
      .fn()
      .mockRejectedValueOnce(new Error("db down"))
      .mockResolvedValue(2);
    await expect(cache.getOrSet("k", 10, loader)).rejects.toThrow("db down");
    await expect(cache.getOrSet("k", 10, loader)).resolves.toBe(2);
  });

  it("stays bounded: the oldest entry goes when the cap is reached", async () => {
    const cache = new CacheService(clock, 2);
    const loader = jest.fn(async () => "v");
    await cache.getOrSet("a", 10, loader);
    await cache.getOrSet("b", 10, loader);
    await cache.getOrSet("c", 10, loader);
    loader.mockClear();
    await cache.getOrSet("b", 10, loader);
    await cache.getOrSet("c", 10, loader);
    expect(loader).not.toHaveBeenCalled();
    await cache.getOrSet("a", 10, loader);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("returns copies, so a caller cannot mutate the cached value", async () => {
    const cache = new CacheService(clock);
    const first = await cache.getOrSet("k", 10, async () => ({ n: 1 }));
    (first as { n: number }).n = 99;
    await expect(
      cache.getOrSet("k", 10, async () => ({ n: 2 })),
    ).resolves.toEqual({ n: 1 });
  });
});
