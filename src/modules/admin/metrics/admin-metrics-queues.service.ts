import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import {
  ADMIN_QUEUE_PREVIEW_LIMIT,
  ADMIN_QUEUE_SLA_HOURS,
  AdminQueueKeys,
  REPORT_PRIORITY_URGENT,
  type AdminQueue,
  type AdminQueueKey,
  type AdminQueuePreview,
  type AdminQueues,
} from "@shared";

import { PrismaService } from "../../../infra/prisma/prisma.service";

import { applicantName, humanizeEnum, reportLabel } from "./metrics-format";
import {
  OPEN_REPORT_STATUSES,
  REPORT_STATUS_REVIEWING,
  REVIEW_PROJECT_STATUS,
  VERIFICATION_PENDING,
} from "./metrics.constants";
import { slaCutoffs, slaHoursFor, waitState } from "./metrics-sla";
import { PROJECT_SINCE, utcInstant } from "./metrics-sql";

interface QueueCounts {
  open: number;
  overdue: number;
  atRisk: number;
  urgent: number;
  oldestSince: Date | null;
}

interface PreviewSource {
  id: string;
  label: string;
  detail: string | null;
  since: Date;
  slaHours: number;
}

interface CountsQuery {
  /** `FROM … WHERE …` selecting exactly the queue's open items. */
  from: Prisma.Sql;
  /** When each item entered the queue. */
  since: Prisma.Sql;
  /** Per-row cutoffs (a CASE for reports, whose SLA depends on priority). */
  overdueBefore: Prisma.Sql;
  atRiskBefore: Prisma.Sql;
  urgent: Prisma.Sql;
}

const URGENT_REPORT = Prisma.sql`"priority" = ${REPORT_PRIORITY_URGENT}::"ReportPriority"`;
const NOT_URGENT = Prisma.sql`false`;

/** Cutoffs as SQL instants for one SLA. */
function cutoffsSql(now: Date, slaHours: number) {
  const { overdueBefore, atRiskBefore } = slaCutoffs(now, slaHours);
  return {
    overdueBefore: utcInstant(overdueBefore),
    atRiskBefore: utcInstant(atRiskBefore),
  };
}

/**
 * What waits on the team, per queue: one counting query (open, overdue, at
 * risk, urgent, oldest via count(*) FILTER) and one preview query each.
 * Overdue = waited > SLA; at risk = waited > SLA/2 and not overdue (plan §3).
 * Filters match the queue pages they summarise. Previews are the head of each
 * queue in the order its page shows it: oldest first, except reports, which
 * the page sorts priority first (URGENT on top), then oldest.
 */
@Injectable()
export class AdminMetricsQueuesService {
  constructor(private readonly prisma: PrismaService) {}

  async queues(now = new Date()): Promise<AdminQueues> {
    const [queues, openSupportRequests] = await Promise.all([
      Promise.all([
        this.projects(now),
        this.verifications(now),
        this.reports(now),
        this.bookingAttention(now),
      ]),
      // UX phase B8: one count on SupportRequest(status, createdAt).
      this.prisma.supportRequest.count({ where: { status: "OPEN" } }),
    ]);
    return { queues, openSupportRequests, generatedAt: now.toISOString() };
  }

  private async counts(q: CountsQuery): Promise<QueueCounts> {
    const rows = await this.prisma.$queryRaw<QueueCounts[]>`
      SELECT count(*)::int AS "open",
        (count(*) FILTER (WHERE ${q.since} < ${q.overdueBefore}))::int AS "overdue",
        (count(*) FILTER (
          WHERE ${q.since} >= ${q.overdueBefore} AND ${q.since} < ${q.atRiskBefore}
        ))::int AS "atRisk",
        (count(*) FILTER (WHERE ${q.urgent}))::int AS "urgent",
        min(${q.since}) AS "oldestSince"
      ${q.from}`;
    return rows[0];
  }

  /** Waits from submittedAt; rows stamped before the column use updatedAt. */
  private async projects(now: Date): Promise<AdminQueue> {
    const key = AdminQueueKeys.PROJECTS;
    const from = Prisma.sql`FROM "Project" p
      WHERE p."status" = ${REVIEW_PROJECT_STATUS}::"ProjectStatus" AND p."deletedAt" IS NULL`;
    const [counts, rows] = await Promise.all([
      this.counts({
        from,
        since: PROJECT_SINCE,
        ...cutoffsSql(now, slaHoursFor(key)),
        urgent: NOT_URGENT,
      }),
      this.prisma.$queryRaw<
        {
          id: string;
          title: string;
          since: Date;
          republished: boolean;
          company: string;
        }[]
      >`
        SELECT p."id", p."title", ${PROJECT_SINCE} AS "since",
          p."firstPublishedAt" IS NOT NULL AS "republished",
          pp."companyName" AS "company"
        FROM "Project" p JOIN "ProducerProfile" pp ON pp."id" = p."producerId"
        WHERE p."status" = ${REVIEW_PROJECT_STATUS}::"ProjectStatus" AND p."deletedAt" IS NULL
        ORDER BY 3 ASC, p."id" ASC
        LIMIT ${ADMIN_QUEUE_PREVIEW_LIMIT}`,
    ]);
    const previews = rows.map((p) => ({
      id: p.id,
      label: p.title,
      // A project that was live before is back for an edit re-review.
      detail: p.republished ? `${p.company} · re-review` : p.company,
      since: p.since,
      slaHours: slaHoursFor(key),
    }));
    return toQueue(key, now, counts, previews);
  }

  /**
   * Matches the verifications admin page (VerificationRepository.list),
   * which does not filter soft-deleted accounts: a pending check from an
   * account closed since is still on the page for an operator to clear.
   */
  private async verifications(now: Date): Promise<AdminQueue> {
    const key = AdminQueueKeys.VERIFICATIONS;
    const pending = Prisma.sql`"status" = ${VERIFICATION_PENDING}::"VerificationStatus"`;
    const [counts, rows] = await Promise.all([
      this.counts({
        from: Prisma.sql`FROM "Verification" WHERE ${pending}`,
        since: Prisma.sql`"createdAt"`,
        ...cutoffsSql(now, slaHoursFor(key)),
        urgent: NOT_URGENT,
      }),
      this.prisma.$queryRaw<
        {
          id: string;
          kind: string;
          since: Date;
          fullName: string | null;
          displayName: string | null;
          companyName: string | null;
        }[]
      >`
        SELECT v."id", v."kind", v."createdAt" AS "since", u."fullName",
          tp."displayName", pp."companyName"
        FROM "Verification" v
        JOIN "User" u ON u."id" = v."userId"
        LEFT JOIN "TalentProfile" tp ON tp."userId" = u."id"
        LEFT JOIN "ProducerProfile" pp ON pp."userId" = u."id"
        WHERE v."status" = ${VERIFICATION_PENDING}::"VerificationStatus"
        ORDER BY v."createdAt" ASC, v."id" ASC
        LIMIT ${ADMIN_QUEUE_PREVIEW_LIMIT}`,
    ]);
    const previews = rows.map((v) => ({
      id: v.id,
      label: applicantName(toApplicant(v)) ?? "Unnamed applicant",
      detail: humanizeEnum(v.kind),
      since: v.since,
      slaHours: slaHoursFor(key),
    }));
    return toQueue(key, now, counts, previews);
  }

  /** URGENT reports wait against 4 h, every other priority against 24 h. */
  private async reports(now: Date): Promise<AdminQueue> {
    const key = AdminQueueKeys.REPORTS;
    const urgentCut = cutoffsSql(now, slaHoursFor(key, REPORT_PRIORITY_URGENT));
    const normalCut = cutoffsSql(now, slaHoursFor(key));
    const pick = (urgent: Prisma.Sql, normal: Prisma.Sql) =>
      Prisma.sql`CASE WHEN ${URGENT_REPORT} THEN ${urgent} ELSE ${normal} END`;
    const open = Prisma.sql`"status" = ANY(${[...OPEN_REPORT_STATUSES]}::"ReportStatus"[])`;
    const [counts, rows] = await Promise.all([
      this.counts({
        from: Prisma.sql`FROM "Report" WHERE ${open}`,
        since: Prisma.sql`"createdAt"`,
        overdueBefore: pick(urgentCut.overdueBefore, normalCut.overdueBefore),
        atRiskBefore: pick(urgentCut.atRiskBefore, normalCut.atRiskBefore),
        urgent: URGENT_REPORT,
      }),
      this.prisma.$queryRaw<
        {
          id: string;
          reason: string;
          subjectType: string;
          priority: string;
          status: string;
          createdAt: Date;
        }[]
      >`
        SELECT "id", "reason", "subjectType", "priority", "status", "createdAt"
        FROM "Report"
        WHERE ${open}
        ORDER BY "priority" DESC, "createdAt" ASC, "id" ASC
        LIMIT ${ADMIN_QUEUE_PREVIEW_LIMIT}`,
    ]);
    const previews = rows.map((r) => ({
      id: r.id,
      label: reportLabel(r),
      detail: `${humanizeEnum(r.priority)} priority${r.status === REPORT_STATUS_REVIEWING ? " · in review" : ""}`,
      since: r.createdAt,
      slaHours: slaHoursFor(key, r.priority),
    }));
    return toQueue(key, now, counts, previews);
  }

  private async bookingAttention(now: Date): Promise<AdminQueue> {
    const key = AdminQueueKeys.BOOKING_ATTENTION;
    const [counts, rows] = await Promise.all([
      this.counts({
        from: Prisma.sql`FROM "BookingAttention" WHERE "resolvedAt" IS NULL`,
        since: Prisma.sql`"createdAt"`,
        ...cutoffsSql(now, slaHoursFor(key)),
        urgent: NOT_URGENT,
      }),
      this.prisma.$queryRaw<
        {
          id: string;
          reason: string;
          since: Date;
          roleTitle: string;
          projectTitle: string;
        }[]
      >`
        SELECT ba."id", ba."reason", ba."createdAt" AS "since",
          r."title" AS "roleTitle", p."title" AS "projectTitle"
        FROM "BookingAttention" ba
        JOIN "Booking" b ON b."id" = ba."bookingId"
        JOIN "Role" r ON r."id" = b."roleId"
        JOIN "Project" p ON p."id" = r."projectId"
        WHERE ba."resolvedAt" IS NULL
        ORDER BY ba."createdAt" ASC, ba."id" ASC
        LIMIT ${ADMIN_QUEUE_PREVIEW_LIMIT}`,
    ]);
    const previews = rows.map((a) => ({
      id: a.id,
      label: a.projectTitle,
      detail: `${a.roleTitle} · ${humanizeEnum(a.reason)}`,
      since: a.since,
      slaHours: slaHoursFor(key),
    }));
    return toQueue(key, now, counts, previews);
  }
}

function toApplicant(row: {
  fullName: string | null;
  displayName: string | null;
  companyName: string | null;
}) {
  return {
    fullName: row.fullName,
    talentProfile: row.displayName ? { displayName: row.displayName } : null,
    producerProfile: row.companyName ? { companyName: row.companyName } : null,
  };
}

function toQueue(
  key: AdminQueueKey,
  now: Date,
  counts: QueueCounts,
  previews: readonly PreviewSource[],
): AdminQueue {
  const oldest: AdminQueuePreview[] = previews.map((p) => ({
    id: p.id,
    label: p.label,
    detail: p.detail,
    since: p.since.toISOString(),
    overdue: waitState(p.since, now, p.slaHours) === "overdue",
  }));
  return {
    key,
    open: counts.open,
    overdue: counts.overdue,
    atRisk: counts.atRisk,
    urgent: counts.urgent,
    oldestSince: counts.oldestSince?.toISOString() ?? null,
    slaHours: ADMIN_QUEUE_SLA_HOURS[key],
    oldest,
  };
}
