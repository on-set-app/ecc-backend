import type { Prisma } from "@prisma/client";

import { RateLimitError } from "../errors/app-error";

// =============================================================================
// Per-account limits counted on the account's own stored rows (UX phase B8:
// support requests, GENERAL reports).
// -----------------------------------------------------------------------------
// The API's request limiter (@Throttle on ApiThrottlerGuard) keeps its
// counters in process memory: per instance, reset by every deploy, and off
// outside production. That suits a per-minute burst cap, not "3 an hour and
// 10 a day" for an account. These limits count the rows the account already
// wrote, over sliding windows, under a per-account advisory lock taken in the
// same transaction as the insert, so parallel requests cannot all pass the
// count. Over a limit the answer is the limiter's own: 429 RATE_LIMITED with
// params.retryAfterSeconds (GlobalExceptionFilter adds the Retry-After
// header).
// =============================================================================

export interface StoredRateWindow {
  /** Rows allowed inside the window, this one included. */
  readonly limit: number;
  readonly windowMs: number;
}

export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

/** How far back, and how many rows, a count over `windows` needs to read. */
export function storedRateLookback(windows: readonly StoredRateWindow[]): {
  readonly windowMs: number;
  readonly take: number;
} {
  return {
    windowMs: Math.max(...windows.map((w) => w.windowMs)),
    take: Math.max(...windows.map((w) => w.limit)),
  };
}

/**
 * Seconds until one more row fits every window, or null when it fits now.
 * `newestFirst` is the account's rows' times, newest first, at least
 * `storedRateLookback(windows).take` of them when that many exist inside the
 * longest window. A window is full when it already holds `limit` rows; it
 * frees a slot when the limit-th newest of them leaves it.
 */
export function storedRateRetryAfter(
  newestFirst: readonly Date[],
  windows: readonly StoredRateWindow[],
  now: Date,
): number | null {
  let waitMs = 0;
  for (const w of windows) {
    const inWindow = newestFirst.filter(
      (t) => t.getTime() > now.getTime() - w.windowMs,
    );
    if (inWindow.length < w.limit) continue;
    const frees = inWindow[w.limit - 1].getTime() + w.windowMs;
    waitMs = Math.max(waitMs, frees - now.getTime());
  }
  return waitMs > 0 ? Math.max(1, Math.ceil(waitMs / 1000)) : null;
}

/** The limiter's 429, with the wait in params.retryAfterSeconds. */
export function storedRateLimited(retryAfterSeconds: number): RateLimitError {
  return new RateLimitError(
    "Too many requests",
    `Please try again in ${retryAfterSeconds} seconds.`,
    { retryAfterSeconds },
  );
}

/**
 * Serialise one account's writes under `scope` until the transaction ends,
 * so the count read next is the one the insert is judged against.
 */
export async function lockAccountScope(
  tx: Prisma.TransactionClient,
  scope: string,
  userId: string,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${scope}:${userId}`}))`;
}
