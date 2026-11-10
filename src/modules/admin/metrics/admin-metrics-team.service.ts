import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import {
  ADMIN_DECISION_ACTIONS,
  ADMIN_QUEUE_SLA_HOURS,
  AdminQueueKeys,
  REPORT_PRIORITY_URGENT,
  Roles,
  URGENT_REPORT_SLA_HOURS,
  type AdminDecisionAction,
  type AdminQueueKey,
  type MetricsRange,
  type MetricsTeam,
  type TeamDecisionSpeed,
  type TeamOperator,
} from "@shared";

import { PrismaService } from "../../../infra/prisma/prisma.service";

import { rangeWindow } from "./metrics-buckets";
import {
  buildHeatmap,
  pct,
  roundHours,
  type HeatmapCell,
} from "./metrics-format";
import { DECIDED_VERIFICATION_STATUSES } from "./metrics.constants";
import {
  cairoLocal,
  DECISION_ACTIONS,
  isDecisionAction,
  within,
} from "./metrics-sql";

const MS_PER_DAY = 86_400_000;
/** How far back `lastActiveAt` looks, so the max() stays an index range. */
const LAST_ACTIVE_LOOKBACK_DAYS = 365;

interface DecisionCountRow {
  actorId: string;
  action: string;
  count: number;
}

interface SpeedRow {
  queue: AdminQueueKey;
  decided: number;
  median: number | null;
  p90: number | null;
  within: number;
}

/** Every queue has a decision speed, in queue order. */
const SPEED_QUEUES = [
  AdminQueueKeys.PROJECTS,
  AdminQueueKeys.VERIFICATIONS,
  AdminQueueKeys.REPORTS,
  AdminQueueKeys.BOOKING_ATTENTION,
] as const;

/**
 * Team speed and workload. Operators are the live (non-deleted) ADMIN
 * accounts, zero rows included; `lastActiveAt` is their latest decision in
 * the last 365 days (not just the range), else null. withinSlaPct = decided items whose wait
 * was ≤ the SLA they waited against (URGENT reports: 4 h), of all decided.
 */
@Injectable()
export class AdminMetricsTeamService {
  constructor(private readonly prisma: PrismaService) {}

  async team(range: MetricsRange, now = new Date()): Promise<MetricsTeam> {
    const { start: from, end } = rangeWindow(range, now);
    const [operators, speed, heatmap] = await Promise.all([
      this.operators(from, end, now),
      this.speed(from, end),
      this.heatmap(from, end),
    ]);
    return {
      range,
      operators,
      speed,
      heatmap,
      generatedAt: now.toISOString(),
    };
  }

  private async operators(
    from: Date,
    to: Date,
    now: Date,
  ): Promise<TeamOperator[]> {
    const lookback = new Date(
      now.getTime() - LAST_ACTIVE_LOOKBACK_DAYS * MS_PER_DAY,
    );
    const [admins, counts, last] = await Promise.all([
      this.prisma.user.findMany({
        where: { role: Roles.ADMIN, deletedAt: null },
        select: { id: true, email: true },
      }),
      this.prisma.$queryRaw<DecisionCountRow[]>`
        SELECT "actorId", "action", count(*)::int AS "count"
        FROM "AuditLog"
        WHERE "actorId" IS NOT NULL
          AND ${isDecisionAction(Prisma.sql`"action"`)}
          AND ${within(Prisma.sql`"createdAt"`, from, to)}
        GROUP BY 1, 2`,
      this.prisma.auditLog.groupBy({
        by: ["actorId"],
        where: {
          action: { in: DECISION_ACTIONS },
          actorId: { not: null },
          createdAt: { gte: lookback },
        },
        _max: { createdAt: true },
      }),
    ]);
    const lastActive = new Map(
      last.map((r) => [r.actorId, r._max.createdAt ?? null]),
    );
    return admins
      .map((admin) => toOperator(admin, counts, lastActive.get(admin.id)))
      .sort(
        (a, b) =>
          b.decisions - a.decisions ||
          (a.email ?? "").localeCompare(b.email ?? ""),
      );
  }

  private async speed(from: Date, to: Date): Promise<TeamDecisionSpeed[]> {
    const rows = await this.prisma.$queryRaw<SpeedRow[]>`
      SELECT s."queue", count(*)::int AS "decided",
        (percentile_cont(0.5) WITHIN GROUP (ORDER BY s."hours"))::float8 AS "median",
        (percentile_cont(0.9) WITHIN GROUP (ORDER BY s."hours"))::float8 AS "p90",
        (count(*) FILTER (WHERE s."hours" <= s."sla"))::int AS "within"
      FROM (${decidedItems(from, to)}) s
      GROUP BY 1`;
    const byQueue = new Map(rows.map((r) => [r.queue, r]));
    return SPEED_QUEUES.map((queue) => toSpeed(queue, byQueue.get(queue)));
  }

  private async heatmap(from: Date, to: Date): Promise<number[][]> {
    const local = cairoLocal(Prisma.sql`"createdAt"`);
    const cells = await this.prisma.$queryRaw<HeatmapCell[]>`
      SELECT extract(dow FROM ${local})::int AS "dow",
        extract(hour FROM ${local})::int AS "hour",
        count(*)::int AS "count"
      FROM "AuditLog"
      WHERE ${isDecisionAction(Prisma.sql`"action"`)}
        AND ${within(Prisma.sql`"createdAt"`, from, to)}
      GROUP BY 1, 2`;
    return buildHeatmap(cells);
  }
}

function hours(end: Prisma.Sql, start: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(extract(epoch FROM (${end} - ${start})) / 3600)::float8`;
}

/**
 * One row per item decided in the range: (queue, hours waited, SLA).
 * Projects: moderatedAt − submittedAt, only where submittedAt exists (older
 * decisions have no true submit time) and precedes the decision.
 */
function decidedItems(from: Date, to: Date): Prisma.Sql {
  const inRange = (column: Prisma.Sql) => within(column, from, to);
  return Prisma.sql`
    SELECT ${AdminQueueKeys.PROJECTS}::text AS "queue",
      ${hours(Prisma.sql`p."moderatedAt"`, Prisma.sql`p."submittedAt"`)} AS "hours",
      ${ADMIN_QUEUE_SLA_HOURS.projects}::float8 AS "sla"
    FROM "Project" p
    WHERE p."submittedAt" IS NOT NULL AND p."deletedAt" IS NULL
      AND p."moderatedAt" >= p."submittedAt"
      AND ${inRange(Prisma.sql`p."moderatedAt"`)}
    UNION ALL
    SELECT ${AdminQueueKeys.VERIFICATIONS}::text,
      ${hours(Prisma.sql`v."reviewedAt"`, Prisma.sql`v."createdAt"`)},
      ${ADMIN_QUEUE_SLA_HOURS.verifications}::float8
    FROM "Verification" v
    -- Like the verifications admin page, decisions on since-deleted accounts
    -- still count: the operator did the work either way.
    WHERE v."status" = ANY(${[...DECIDED_VERIFICATION_STATUSES]}::"VerificationStatus"[])
      AND ${inRange(Prisma.sql`v."reviewedAt"`)}
    UNION ALL
    SELECT ${AdminQueueKeys.REPORTS}::text,
      ${hours(Prisma.sql`r."resolvedAt"`, Prisma.sql`r."createdAt"`)},
      CASE WHEN r."priority" = ${REPORT_PRIORITY_URGENT}::"ReportPriority"
        THEN ${URGENT_REPORT_SLA_HOURS}::float8
        ELSE ${ADMIN_QUEUE_SLA_HOURS.reports}::float8 END
    FROM "Report" r
    WHERE ${inRange(Prisma.sql`r."resolvedAt"`)}
    UNION ALL
    SELECT ${AdminQueueKeys.BOOKING_ATTENTION}::text,
      ${hours(Prisma.sql`ba."resolvedAt"`, Prisma.sql`ba."createdAt"`)},
      ${ADMIN_QUEUE_SLA_HOURS.bookingAttention}::float8
    FROM "BookingAttention" ba
    WHERE ${inRange(Prisma.sql`ba."resolvedAt"`)}`;
}

function decisionKind(action: string): "approve" | "reject" | null {
  return ADMIN_DECISION_ACTIONS[action as AdminDecisionAction] ?? null;
}

function toOperator(
  admin: { id: string; email: string | null },
  counts: readonly DecisionCountRow[],
  lastActiveAt: Date | null | undefined,
): TeamOperator {
  const mine = counts.filter((c) => c.actorId === admin.id);
  const sum = (kind: "approve" | "reject" | "any") =>
    mine
      .filter((c) => kind === "any" || decisionKind(c.action) === kind)
      .reduce((total, c) => total + c.count, 0);
  return {
    userId: admin.id,
    email: admin.email,
    decisions: sum("any"),
    approvals: sum("approve"),
    rejections: sum("reject"),
    lastActiveAt: lastActiveAt?.toISOString() ?? null,
  };
}

function toSpeed(
  queue: AdminQueueKey,
  row: SpeedRow | undefined,
): TeamDecisionSpeed {
  if (!row) {
    return {
      queue,
      decided: 0,
      medianHours: null,
      p90Hours: null,
      withinSlaPct: null,
    };
  }
  return {
    queue,
    decided: row.decided,
    medianHours: roundHours(row.median),
    p90Hours: roundHours(row.p90),
    withinSlaPct: pct(row.within, row.decided),
  };
}
