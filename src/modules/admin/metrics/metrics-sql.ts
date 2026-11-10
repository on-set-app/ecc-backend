import { Prisma } from "@prisma/client";

import {
  ADMIN_DECISION_ACTIONS,
  PLATFORM_TIMEZONE,
  type MetricsBucket,
} from "@shared";

// =============================================================================
// SQL fragments for the metrics queries. Timestamp columns are
// `timestamp without time zone` holding UTC, and a session may run in any
// zone (dev runs Africa/Cairo), so nothing here relies on the session TZ:
//   - range bounds are UTC instants (metrics-buckets.ts) bound as ISO text
//     and turned into UTC-naive timestamps, compared against the raw column
//     (index-friendly);
//   - bucketing goes UTC-naive column → Cairo wall clock → date_trunc.
// Every value is a bound parameter; identifiers and enum type names are
// fixed strings in code. Callers GROUP BY ordinal: the same fragment
// rendered twice gets different parameter numbers, which Postgres would
// treat as different expressions.
// =============================================================================

const UTC = "UTC";

/** Audit actions that count as an operator decision. */
export const DECISION_ACTIONS = Object.keys(ADMIN_DECISION_ACTIONS);

/** Display-name fields for an account (talent, producer, legal name). */
export const APPLICANT_SELECT = {
  fullName: true,
  talentProfile: { select: { displayName: true } },
  producerProfile: { select: { companyName: true } },
} as const satisfies Prisma.UserSelect;

/** An instant as the UTC-naive timestamp the columns store. */
export function utcInstant(instant: Date): Prisma.Sql {
  return Prisma.sql`(${instant.toISOString()}::timestamptz AT TIME ZONE ${UTC})`;
}

/** A stored UTC-naive column read as Cairo wall-clock time. */
export function cairoLocal(column: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`((${column} AT TIME ZONE ${UTC}) AT TIME ZONE ${PLATFORM_TIMEZONE})`;
}

/** `from <= column < to`. */
export function within(column: Prisma.Sql, from: Date, to: Date): Prisma.Sql {
  return Prisma.sql`${column} >= ${utcInstant(from)} AND ${column} < ${utcInstant(to)}`;
}

/** The Cairo day (`YYYY-MM-DD`) starting the bucket a column falls in. */
export function bucketDay(
  column: Prisma.Sql,
  bucket: MetricsBucket,
): Prisma.Sql {
  const local = cairoLocal(column);
  if (bucket === "week") {
    // date_trunc('week') starts on Monday; shift so weeks start Saturday.
    return Prisma.sql`to_char(date_trunc('week', ${local} + interval '2 days') - interval '2 days', 'YYYY-MM-DD')`;
  }
  if (bucket === "month") {
    return Prisma.sql`to_char(date_trunc('month', ${local}), 'YYYY-MM-DD')`;
  }
  return Prisma.sql`to_char(date_trunc('day', ${local}), 'YYYY-MM-DD')`;
}

/** `"action" IN (…decision actions)`. */
export function isDecisionAction(column: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`${column} IN (${Prisma.join(DECISION_ACTIONS)})`;
}

/** When a project entered review; rows stamped before submittedAt use updatedAt. */
export const PROJECT_SINCE = Prisma.sql`COALESCE(p."submittedAt", p."updatedAt")`;

/**
 * Applications that still count: their project is not soft-deleted and the
 * talent did not close their account. Alias `a`.
 */
export const FROM_COUNTED_APPLICATIONS = Prisma.sql`
  "Application" a
  JOIN "Role" r ON r."id" = a."roleId"
  JOIN "Project" p ON p."id" = r."projectId"
  JOIN "TalentProfile" t ON t."id" = a."talentId"
  WHERE p."deletedAt" IS NULL AND t."deletedAt" IS NULL`;

/** Bookings that still count: project, talent and producer not deleted. Alias `b`. */
export const FROM_COUNTED_BOOKINGS = Prisma.sql`
  "Booking" b
  JOIN "Role" r ON r."id" = b."roleId"
  JOIN "Project" p ON p."id" = r."projectId"
  JOIN "TalentProfile" t ON t."id" = b."talentId"
  JOIN "ProducerProfile" pp ON pp."id" = b."producerId"
  WHERE p."deletedAt" IS NULL AND t."deletedAt" IS NULL AND pp."deletedAt" IS NULL`;
