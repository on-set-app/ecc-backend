import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import { FunnelStepKeys, type MetricsFunnel, type MetricsRange } from "@shared";

import { PrismaService } from "../../../infra/prisma/prisma.service";

import { rangeWindow } from "./metrics-buckets";
import { pct, ratio, roundHours } from "./metrics-format";
import {
  FILLED_BOOKING_STATUSES,
  SHORTLISTED_APPLICATION_STATUSES,
} from "./metrics.constants";
import {
  FROM_COUNTED_APPLICATIONS,
  FROM_COUNTED_BOOKINGS,
  within,
} from "./metrics-sql";

interface FunnelRow {
  rolesOpened: number;
  applications: number;
  shortlisted: number;
  bookingsIssued: number;
  bookingsAccepted: number;
  bookingsCompleted: number;
  bookingsDeclined: number;
  medianHoursToFirstApplication: number | null;
  rolesClosed: number;
  rolesFilled: number;
}

/**
 * Marketplace funnel for a range. Each step counts records whose own
 * timestamp falls in the range (not a cohort), per the plan §3.
 *
 * Decisions beyond the plan:
 * - A role "opens" when both it exists and its project is live:
 *   GREATEST(role.createdAt, project.firstPublishedAt). Roles drafted before
 *   review would otherwise count the review wait as "time to first apply".
 * - Median time to first application covers roles opened in the range that
 *   have at least one application (ever); roles with none are left out.
 * - Fill rate: roles closed in the range on ever-published projects that hold
 *   a booking still ACCEPTED or COMPLETED (an accepted-then-cancelled booking
 *   does not fill a role).
 */
@Injectable()
export class AdminMetricsFunnelService {
  constructor(private readonly prisma: PrismaService) {}

  async funnel(range: MetricsRange, now = new Date()): Promise<MetricsFunnel> {
    const { start, end } = rangeWindow(range, now);
    const row = await this.query(start, end);
    return {
      range,
      steps: [
        { key: FunnelStepKeys.ROLES_OPENED, value: row.rolesOpened },
        { key: FunnelStepKeys.APPLICATIONS, value: row.applications },
        { key: FunnelStepKeys.SHORTLISTED, value: row.shortlisted },
        { key: FunnelStepKeys.BOOKINGS_ISSUED, value: row.bookingsIssued },
        { key: FunnelStepKeys.BOOKINGS_ACCEPTED, value: row.bookingsAccepted },
        {
          key: FunnelStepKeys.BOOKINGS_COMPLETED,
          value: row.bookingsCompleted,
        },
      ],
      health: {
        applicationsPerRole: ratio(row.applications, row.rolesOpened),
        medianHoursToFirstApplication: roundHours(
          row.medianHoursToFirstApplication,
        ),
        offerAcceptRatePct: pct(
          row.bookingsAccepted,
          row.bookingsAccepted + row.bookingsDeclined,
        ),
        fillRatePct: pct(row.rolesFilled, row.rolesClosed),
      },
      generatedAt: now.toISOString(),
    };
  }

  private async query(from: Date, to: Date): Promise<FunnelRow> {
    const inRange = (column: Prisma.Sql) => within(column, from, to);
    const rows = await this.prisma.$queryRaw<FunnelRow[]>`
      WITH opened AS (
        SELECT r."id", GREATEST(r."createdAt", p."firstPublishedAt") AS "openedAt"
        FROM "Role" r JOIN "Project" p ON p."id" = r."projectId"
        WHERE p."firstPublishedAt" IS NOT NULL AND p."deletedAt" IS NULL
          AND ${inRange(Prisma.sql`r."createdAt"`)}
      ),
      first_app AS (
        SELECT o."openedAt", min(a."createdAt") AS "firstAt"
        FROM opened o JOIN "Application" a ON a."roleId" = o."id"
        GROUP BY o."id", o."openedAt"
      ),
      closed AS (
        SELECT r."id"
        FROM "Role" r JOIN "Project" p ON p."id" = r."projectId"
        WHERE p."firstPublishedAt" IS NOT NULL AND p."deletedAt" IS NULL
          AND ${inRange(Prisma.sql`r."closedAt"`)}
      )
      SELECT
        (SELECT count(*)::int FROM opened) AS "rolesOpened",
        (SELECT count(*)::int FROM ${FROM_COUNTED_APPLICATIONS}
          AND ${inRange(Prisma.sql`a."createdAt"`)}) AS "applications",
        (SELECT count(*)::int FROM ${FROM_COUNTED_APPLICATIONS}
          AND a."status" = ANY(${[...SHORTLISTED_APPLICATION_STATUSES]}::"ApplicationStatus"[])
          AND ${inRange(Prisma.sql`a."createdAt"`)}) AS "shortlisted",
        (SELECT count(*)::int FROM ${FROM_COUNTED_BOOKINGS}
          AND ${inRange(Prisma.sql`b."issuedAt"`)}) AS "bookingsIssued",
        (SELECT count(*)::int FROM ${FROM_COUNTED_BOOKINGS}
          AND ${inRange(Prisma.sql`b."acceptedAt"`)}) AS "bookingsAccepted",
        (SELECT count(*)::int FROM ${FROM_COUNTED_BOOKINGS}
          AND ${inRange(Prisma.sql`b."completedAt"`)}) AS "bookingsCompleted",
        (SELECT count(*)::int FROM ${FROM_COUNTED_BOOKINGS}
          AND ${inRange(Prisma.sql`b."declinedAt"`)}) AS "bookingsDeclined",
        (SELECT (percentile_cont(0.5) WITHIN GROUP (
            ORDER BY GREATEST(0, extract(epoch FROM ("firstAt" - "openedAt")) / 3600)
          ))::float8 FROM first_app) AS "medianHoursToFirstApplication",
        (SELECT count(*)::int FROM closed) AS "rolesClosed",
        (SELECT count(*)::int FROM closed c WHERE EXISTS (
          SELECT 1 FROM "Booking" b
          WHERE b."roleId" = c."id" AND b."status" = ANY(${[...FILLED_BOOKING_STATUSES]}::"BookingStatus"[])
        )) AS "rolesFilled"`;
    return rows[0];
  }
}
