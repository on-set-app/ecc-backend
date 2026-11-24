import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import {
  EgyptGovernorates,
  KpiKeys,
  Roles,
  KpiKeyValues,
  type Kpi,
  type KpiKey,
  type MetricsGeo,
  type MetricsGeoRow,
  type MetricsOverview,
  type MetricsRange,
} from "@shared";

import { PrismaService } from "../../../infra/prisma/prisma.service";

import { denseSeries, rangeWindow, type RangeWindow } from "./metrics-buckets";
import { LIVE_PROJECT_STATUS, PAY_STATUS_PAID } from "./metrics.constants";
import {
  bucketDay,
  FROM_COUNTED_APPLICATIONS,
  FROM_COUNTED_BOOKINGS,
  within,
} from "./metrics-sql";

/** Live = PUBLISHED, not hidden by moderation, not soft-deleted. */
export const LIVE_PROJECT_WHERE = {
  status: LIVE_PROJECT_STATUS,
  hiddenAt: null,
  deletedAt: null,
} as const satisfies Prisma.ProjectWhereInput;

/** Users that count in point-in-time totals: not deleted, not suspended. */
const ACTIVE_USER_WHERE = {
  deletedAt: null,
  suspendedAt: null,
} as const satisfies Prisma.UserWhereInput;

interface KpiBucketRow {
  k: string;
  day: string;
  total: number;
}

/**
 * Overview KPIs (Insights tiles + Command Center strip) and the governorate
 * breakdown. Definitions: .planning/admin-control-room-PLAN.md §3.
 */
@Injectable()
export class AdminMetricsOverviewService {
  constructor(private readonly prisma: PrismaService) {}

  async overview(
    range: MetricsRange,
    now = new Date(),
  ): Promise<MetricsOverview> {
    const window = rangeWindow(range, now);
    const [rows, totals] = await Promise.all([
      this.kpiBuckets(window),
      this.totals(),
    ]);
    return {
      range,
      bucket: window.bucket,
      bucketStarts: [...window.bucketStarts],
      kpis: KpiKeyValues.map((key) => toKpi(key, rows, window)),
      totals,
      generatedAt: now.toISOString(),
    };
  }

  async geo(now = new Date()): Promise<MetricsGeo> {
    const [talent, producers, projects] = await Promise.all([
      this.prisma.talentProfile.groupBy({
        by: ["governorate"],
        where: { deletedAt: null, user: ACTIVE_USER_WHERE },
        _count: { _all: true },
      }),
      this.prisma.producerProfile.groupBy({
        by: ["governorate"],
        where: { deletedAt: null, user: ACTIVE_USER_WHERE },
        _count: { _all: true },
      }),
      this.prisma.project.groupBy({
        by: ["governorate"],
        where: LIVE_PROJECT_WHERE,
        _count: { _all: true },
      }),
    ]);
    const t = countsBy(talent);
    const p = countsBy(producers);
    const l = countsBy(projects);
    // Values outside the taxonomy (legacy free text) are dropped here.
    const rows: MetricsGeoRow[] = EgyptGovernorates.map((governorate) => ({
      governorate,
      talent: t.get(governorate) ?? 0,
      producers: p.get(governorate) ?? 0,
      liveProjects: l.get(governorate) ?? 0,
    }));
    return { rows, generatedAt: now.toISOString() };
  }

  private async totals(): Promise<MetricsOverview["totals"]> {
    const [talent, producers, liveProjects, openRoles] = await Promise.all([
      this.prisma.user.count({
        where: { role: Roles.TALENT, ...ACTIVE_USER_WHERE },
      }),
      this.prisma.user.count({
        where: { role: Roles.PRODUCER, ...ACTIVE_USER_WHERE },
      }),
      this.prisma.project.count({ where: LIVE_PROJECT_WHERE }),
      this.prisma.role.count({
        where: { closedAt: null, project: LIVE_PROJECT_WHERE },
      }),
    ]);
    return { talent, producers, liveProjects, openRoles };
  }

  /**
   * One pass over every KPI source, bucketed by Cairo period, from the start
   * of the comparison period to the end of the current bucket. Rows before
   * `window.start` form `previous` (see toKpi).
   */
  private kpiBuckets(window: RangeWindow): Promise<KpiBucketRow[]> {
    const { previousFrom: from, end: to, bucket } = window;
    const at = Prisma.sql`s."at"`;
    const inRange = (column: Prisma.Sql) => within(column, from, to);
    return this.prisma.$queryRaw<KpiBucketRow[]>`
      SELECT s."k", ${bucketDay(at, bucket)} AS "day", sum(s."v")::float8 AS "total"
      FROM (
        SELECT ${KpiKeys.TALENT_SIGNUPS}::text AS "k", u."createdAt" AS "at", 1 AS "v"
          FROM "User" u
          WHERE u."role" = ${Roles.TALENT}::"UserRole" AND u."deletedAt" IS NULL
            AND ${inRange(Prisma.sql`u."createdAt"`)}
        UNION ALL
        SELECT ${KpiKeys.PRODUCER_SIGNUPS}::text, u."createdAt", 1
          FROM "User" u
          WHERE u."role" = ${Roles.PRODUCER}::"UserRole" AND u."deletedAt" IS NULL
            AND ${inRange(Prisma.sql`u."createdAt"`)}
        UNION ALL
        SELECT ${KpiKeys.PROJECTS_PUBLISHED}::text, p."firstPublishedAt", 1
          FROM "Project" p
          WHERE p."deletedAt" IS NULL
            AND ${inRange(Prisma.sql`p."firstPublishedAt"`)}
        UNION ALL
        SELECT ${KpiKeys.APPLICATIONS}::text, a."createdAt", 1
          FROM ${FROM_COUNTED_APPLICATIONS}
            AND ${inRange(Prisma.sql`a."createdAt"`)}
        UNION ALL
        SELECT ${KpiKeys.BOOKINGS_ACCEPTED}::text, b."acceptedAt", 1
          FROM ${FROM_COUNTED_BOOKINGS}
            AND ${inRange(Prisma.sql`b."acceptedAt"`)}
        UNION ALL
        SELECT ${KpiKeys.BOOKED_EGP}::text, b."acceptedAt", COALESCE(b."agreedPayAmountEgp", 0)
          FROM ${FROM_COUNTED_BOOKINGS}
            AND b."agreedPayStatus" = ${PAY_STATUS_PAID}::"PayStatus"
            AND ${inRange(Prisma.sql`b."acceptedAt"`)}
      ) s
      GROUP BY 1, 2`;
  }
}

function toKpi(
  key: KpiKey,
  rows: readonly KpiBucketRow[],
  window: RangeWindow,
): Kpi {
  const first = window.bucketStarts[0];
  const mine = rows.filter((r) => r.k === key);
  // Everything before the first bucket came from [previousFrom, start).
  const totals = new Map(mine.map((r) => [r.day, Number(r.total)]));
  const series = denseSeries(window.bucketStarts, totals);
  // YYYY-MM-DD compares correctly as a string.
  const previous = mine
    .filter((r) => r.day < first)
    .reduce((sum, r) => sum + Number(r.total), 0);
  return {
    key,
    value: series.reduce((sum, v) => sum + v, 0),
    previous,
    series,
  };
}

/**
 * Project.governorate is nullable (decision 6: a draft may not have picked
 * one). Live projects always carry one; a null bucket — only reachable for a
 * row that skipped submit — has no governorate to plot, so it is dropped,
 * the same way out-of-taxonomy values are dropped in `geo`.
 */
function countsBy(
  rows: readonly { governorate: string | null; _count: { _all: number } }[],
): Map<string, number> {
  return new Map(
    rows.flatMap((r) =>
      r.governorate === null ? [] : [[r.governorate, r._count._all] as const],
    ),
  );
}
