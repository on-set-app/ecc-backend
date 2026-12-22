import { ErrorCodes } from "@shared";

import {
  DAY_MS,
  HOUR_MS,
  storedRateLimited,
  storedRateLookback,
  storedRateRetryAfter,
} from "./stored-rate-limit";

// =============================================================================
// UX phase B8 — per-account limits counted on stored rows.
// =============================================================================

const NOW = new Date("2026-12-22T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const SUPPORT = [
  { limit: 3, windowMs: HOUR_MS },
  { limit: 10, windowMs: DAY_MS },
];

describe("storedRateRetryAfter", () => {
  it("lets a row through under every limit", () => {
    expect(storedRateRetryAfter([], SUPPORT, NOW)).toBeNull();
    expect(
      storedRateRetryAfter([ago(60_000), ago(120_000)], SUPPORT, NOW),
    ).toBeNull();
  });

  it("waits until the oldest row of a full hour leaves it", () => {
    // Three in the last hour; the third newest is 50 minutes old.
    const rows = [ago(10 * 60_000), ago(20 * 60_000), ago(50 * 60_000)];
    expect(storedRateRetryAfter(rows, SUPPORT, NOW)).toBe(10 * 60);
  });

  it("ignores rows that already left a window", () => {
    const rows = [ago(10 * 60_000), ago(20 * 60_000), ago(HOUR_MS + 1)];
    expect(storedRateRetryAfter(rows, SUPPORT, NOW)).toBeNull();
  });

  it("takes the longer wait when the day is full too", () => {
    // 10 in the day, spread so the hour holds only one.
    const rows = Array.from({ length: 10 }, (_, i) =>
      ago((i + 1) * 2 * HOUR_MS - HOUR_MS),
    );
    // The 10th newest is 19 h old: the day frees a slot in 5 h.
    expect(storedRateRetryAfter(rows, SUPPORT, NOW)).toBe(5 * 3600);
  });

  it("rounds up and never answers zero", () => {
    const rows = [ago(1), ago(2), ago(HOUR_MS - 1)];
    expect(storedRateRetryAfter(rows, SUPPORT, NOW)).toBe(1);
  });
});

describe("storedRateLookback", () => {
  it("reads the longest window, as many rows as the largest limit", () => {
    expect(storedRateLookback(SUPPORT)).toEqual({
      windowMs: DAY_MS,
      take: 10,
    });
  });
});

describe("storedRateLimited", () => {
  it("is the API limiter's 429", () => {
    const err = storedRateLimited(42);
    expect(err.status).toBe(429);
    expect(err.code).toBe(ErrorCodes.RATE_LIMITED);
    expect(err.title).toBe("Too many requests");
    expect(err.message).toBe("Please try again in 42 seconds.");
    expect(err.params).toEqual({ retryAfterSeconds: 42 });
  });
});
