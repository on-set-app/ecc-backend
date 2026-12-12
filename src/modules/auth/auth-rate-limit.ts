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

function utc(date: Date): Prisma.Sql {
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
