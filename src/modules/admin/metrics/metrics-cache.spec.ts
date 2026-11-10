import { METRICS_CACHE_TTL_MS, MetricsCache } from "./metrics-cache";

describe("MetricsCache", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-11-10T10:00:00Z"));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("computes once and serves the value until the TTL passes", async () => {
    const cache = new MetricsCache();
    const compute = jest.fn().mockResolvedValue("v1");

    await expect(cache.getOrCompute("queues", compute)).resolves.toBe("v1");
    jest.advanceTimersByTime(METRICS_CACHE_TTL_MS - 1);
    await expect(cache.getOrCompute("queues", compute)).resolves.toBe("v1");
    expect(compute).toHaveBeenCalledTimes(1);

    compute.mockResolvedValue("v2");
    jest.advanceTimersByTime(1);
    await expect(cache.getOrCompute("queues", compute)).resolves.toBe("v2");
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it("shares one in-flight computation between concurrent callers", async () => {
    const cache = new MetricsCache();
    let resolve!: (value: string) => void;
    const compute = jest.fn(() => new Promise<string>((r) => (resolve = r)));

    const a = cache.getOrCompute("queues", compute);
    const b = cache.getOrCompute("queues", compute);
    resolve("shared");

    await expect(Promise.all([a, b])).resolves.toEqual(["shared", "shared"]);
    expect(compute).toHaveBeenCalledTimes(1);
  });

  it("starts the TTL when the computation settles, not when it starts", async () => {
    const cache = new MetricsCache();
    let resolve!: (value: string) => void;
    const slow = jest.fn(() => new Promise<string>((r) => (resolve = r)));

    const first = cache.getOrCompute("queues", slow);
    jest.advanceTimersByTime(METRICS_CACHE_TTL_MS * 2);
    resolve("late");
    await first;

    jest.advanceTimersByTime(METRICS_CACHE_TTL_MS - 1);
    await expect(cache.getOrCompute("queues", slow)).resolves.toBe("late");
    expect(slow).toHaveBeenCalledTimes(1);
  });

  it("does not cache a failure", async () => {
    const cache = new MetricsCache();
    const compute = jest
      .fn()
      .mockRejectedValueOnce(new Error("db down"))
      .mockResolvedValue("ok");

    await expect(cache.getOrCompute("queues", compute)).rejects.toThrow(
      "db down",
    );
    await expect(cache.getOrCompute("queues", compute)).resolves.toBe("ok");
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it("keeps keys apart", async () => {
    const cache = new MetricsCache();
    await cache.getOrCompute("activity:30", async () => "a");
    await expect(
      cache.getOrCompute("activity:10", async () => "b"),
    ).resolves.toBe("b");
  });
});
