import { Prisma } from "@prisma/client";

import { OtpTooManyAttemptsError } from "../../common/errors/domain-errors";
import type { PrismaService } from "../../infra/prisma/prisma.service";

import { RATE_LIMIT_WINDOW_SECONDS } from "./otp/otp.constants";

// =============================================================================
// The anonymous auth doors' request limits, in Postgres (AuthRateLimit).
// -----------------------------------------------------------------------------
// One fixed one-hour window per `<scope>:<subject>` key, counted by ONE
// statement (`INSERT … ON CONFLICT DO UPDATE … RETURNING count`), so parallel
// requests can never share a count. Used by the code request (otp:email,
// otp:ip) and the email-status check (email-status:email, email-status:ip).
// The ip buckets are keyed by rateLimitIpKey: an IPv4 address, or an IPv6
// /64, so one IPv6 subscriber cannot mint a fresh bucket per address.
// Over the limit it throws the same 429 for every door: OTP_TOO_MANY_ATTEMPTS
// with params.retryAfterSeconds — the app handles one shape.
// =============================================================================

/**
 * The longest window any AuthRateLimit key uses: the one-hour request window
 * of the otp:* and email-status:* scopes. The admin login lockout
 * (`admin:login:fail:*`, admin-auth.service.ts) uses 15 minutes. A new scope
 * with a longer window must raise this, or the sweep deletes live rows.
 */
export const AUTH_RATE_LIMIT_LONGEST_WINDOW_SECONDS = RATE_LIMIT_WINDOW_SECONDS;

/** Grace after the longest window has ended before a row may be deleted. */
export const AUTH_RATE_LIMIT_SWEEP_GRACE_SECONDS = 3600;

/** A UTC `timestamp(3)` literal for raw statements on the auth tables. */
export function utc(date: Date): Prisma.Sql {
  return Prisma.sql`(${date.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
}

export async function consumeAuthRateLimit(
  prisma: PrismaService,
  key: string,
  limit: number,
  now: Date,
  title = "Too many OTP requests; try again later",
): Promise<void> {
  const windowCutoff = new Date(
    now.getTime() - RATE_LIMIT_WINDOW_SECONDS * 1000,
  );
  const rows = await prisma.$queryRaw<
    Array<{ count: number; windowStart: Date }>
  >`
    INSERT INTO "AuthRateLimit" ("key", "count", "windowStart")
    VALUES (${key}, 1, ${utc(now)})
    ON CONFLICT ("key") DO UPDATE
    SET "count" = CASE WHEN "AuthRateLimit"."windowStart" <= ${utc(windowCutoff)}
                       THEN 1 ELSE "AuthRateLimit"."count" + 1 END,
        "windowStart" = CASE WHEN "AuthRateLimit"."windowStart" <= ${utc(windowCutoff)}
                             THEN ${utc(now)} ELSE "AuthRateLimit"."windowStart" END
    RETURNING "count", "windowStart"`;
  const row = rows[0]!;
  if (row.count > limit) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil(
        (row.windowStart.getTime() +
          RATE_LIMIT_WINDOW_SECONDS * 1000 -
          now.getTime()) /
          1000,
      ),
    );
    throw new OtpTooManyAttemptsError(title, undefined, { retryAfterSeconds });
  }
}

/**
 * Refuse with the same 429 as consumeAuthRateLimit when `key` has already
 * reached `limit` in its live window, without counting this request. For
 * limits that count only some outcomes (the referral check counts invalid
 * results only): peek before the work, consume after a counted outcome.
 */
export async function peekAuthRateLimit(
  prisma: PrismaService,
  key: string,
  limit: number,
  now: Date,
  title: string,
): Promise<void> {
  const row = await prisma.authRateLimit.findUnique({ where: { key } });
  if (!row) return;
  const windowEnds =
    row.windowStart.getTime() + RATE_LIMIT_WINDOW_SECONDS * 1000;
  if (windowEnds <= now.getTime() || row.count < limit) return;
  const retryAfterSeconds = Math.max(
    1,
    Math.ceil((windowEnds - now.getTime()) / 1000),
  );
  throw new OtpTooManyAttemptsError(title, undefined, { retryAfterSeconds });
}

/**
 * Give back one request consumeAuthRateLimit counted, for limits that take
 * the slot BEFORE the work so parallel requests cannot all pass a check
 * (the password login's failure budget), when the work turned out not to be
 * a counted outcome. One statement; never below zero.
 */
export async function refundAuthRateLimit(
  prisma: PrismaService,
  key: string,
): Promise<void> {
  await prisma.$executeRaw`
    UPDATE "AuthRateLimit" SET "count" = GREATEST("count" - 1, 0)
    WHERE "key" = ${key}`;
}

/**
 * The hourly sweep (AuthRateLimitSweepCron): deletes every row whose window
 * ended more than AUTH_RATE_LIMIT_SWEEP_GRACE_SECONDS ago, for the longest
 * window any scope uses. Nothing keeps those rows otherwise, and the email
 * scopes' keys hold whatever addresses were typed or probed, in plain text.
 *
 * Deleting a lapsed row changes no answer: every reader treats a lapsed
 * window as no window (consumeAuthRateLimit and the admin lockout restart the
 * count at 1; the lockout's read ignores it). A request racing the delete
 * either restarts the row first (its new windowStart no longer matches, so
 * Postgres re-checks and skips it) or inserts a fresh one after it: count 1
 * either way. Uses the windowStart index. Returns how many rows went.
 */
export async function deleteStaleAuthRateLimits(
  prisma: PrismaService,
  now: Date,
): Promise<number> {
  const cutoff = new Date(
    now.getTime() -
      (AUTH_RATE_LIMIT_LONGEST_WINDOW_SECONDS +
        AUTH_RATE_LIMIT_SWEEP_GRACE_SECONDS) *
        1000,
  );
  const { count } = await prisma.authRateLimit.deleteMany({
    where: { windowStart: { lt: cutoff } },
  });
  return count;
}
