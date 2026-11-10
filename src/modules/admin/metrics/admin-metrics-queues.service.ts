import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

import {
  ADMIN_QUEUE_PREVIEW_LIMIT,
  ADMIN_QUEUE_SLA_HOURS,
  AdminQueueKeys,
  type AdminQueue,
  type AdminQueueKey,
  type AdminQueuePreview,
  type AdminQueues,
} from "@shared";

import { PrismaService } from "../../../infra/prisma/prisma.service";

import { applicantName, humanizeEnum, reportLabel } from "./metrics-format";
import { slaCutoffs, slaHoursFor, waitState } from "./metrics-sla";
import { projectSince } from "./metrics-sql";

const URGENT = "URGENT";

/** Same filters as the queues they summarise (moderation + attention lists). */
const PROJECT_QUEUE = {
  status: "PENDING_REVIEW",
  deletedAt: null,
} as const satisfies Prisma.ProjectWhereInput;
const VERIFICATION_QUEUE = {
  status: "PENDING",
} as const satisfies Prisma.VerificationWhereInput;
const REPORT_QUEUE = {
  status: { in: ["OPEN", "REVIEWING"] },
} as const satisfies Prisma.ReportWhereInput;
const ATTENTION_QUEUE = {
  resolvedAt: null,
} as const satisfies Prisma.BookingAttentionWhereInput;

const APPLICANT_SELECT = {
  fullName: true,
  talentProfile: { select: { displayName: true } },
  producerProfile: { select: { companyName: true } },
} as const satisfies Prisma.UserSelect;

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

/**
 * What waits on the team, per queue. Overdue = waited > SLA; at risk =
 * waited > SLA/2 and not overdue (plan §3). Previews are the head of each
 * queue in the order the queue page shows it: oldest first, except reports,
 * which the queue sorts priority first (URGENT on top), then oldest.
 */
@Injectable()
export class AdminMetricsQueuesService {
  constructor(private readonly prisma: PrismaService) {}

  async queues(now = new Date()): Promise<AdminQueues> {
    const queues = await Promise.all([
      this.projects(now),
      this.verifications(now),
      this.reports(now),
      this.bookingAttention(now),
    ]);
    return { queues, generatedAt: now.toISOString() };
  }

  private async projects(now: Date): Promise<AdminQueue> {
    const key = AdminQueueKeys.PROJECTS;
    const { overdueBefore, atRiskBefore } = slaCutoffs(now, slaHoursFor(key));
    const count = (where: Prisma.ProjectWhereInput) =>
      this.prisma.project.count({ where: { ...PROJECT_QUEUE, ...where } });
    const [open, overdue, atRisk, previews] = await Promise.all([
      count({}),
      count(projectSince({ lt: overdueBefore })),
      count(projectSince({ gte: overdueBefore, lt: atRiskBefore })),
      this.oldestProjects(),
    ]);
    // The merge holds the oldest of both kinds, so its head is the minimum.
    const oldestSince = previews[0]?.since ?? null;
    return toQueue(
      key,
      now,
      { open, overdue, atRisk, urgent: 0, oldestSince },
      previews,
    );
  }

  /**
   * Oldest by COALESCE(submittedAt, updatedAt), which Prisma cannot order
   * by: read the oldest stamped and the oldest legacy rows, merge, keep 3.
   */
  private async oldestProjects(): Promise<PreviewSource[]> {
    const select = {
      id: true,
      title: true,
      submittedAt: true,
      updatedAt: true,
      firstPublishedAt: true,
      producer: { select: { companyName: true } },
    } as const satisfies Prisma.ProjectSelect;
    const take = ADMIN_QUEUE_PREVIEW_LIMIT;
    const [stamped, legacy] = await Promise.all([
      this.prisma.project.findMany({
        where: { ...PROJECT_QUEUE, submittedAt: { not: null } },
        orderBy: [{ submittedAt: "asc" }, { id: "asc" }],
        take,
        select,
      }),
      this.prisma.project.findMany({
        where: { ...PROJECT_QUEUE, submittedAt: null },
        orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
        take,
        select,
      }),
    ]);
    return [...stamped, ...legacy]
      .map((p) => ({
        id: p.id,
        label: p.title,
        // A project that was live before is back for an edit re-review.
        detail: p.firstPublishedAt
          ? `${p.producer.companyName} · re-review`
          : p.producer.companyName,
        since: p.submittedAt ?? p.updatedAt,
        slaHours: slaHoursFor(AdminQueueKeys.PROJECTS),
      }))
      .sort((a, b) => a.since.getTime() - b.since.getTime())
      .slice(0, take);
  }

  private async verifications(now: Date): Promise<AdminQueue> {
    const key = AdminQueueKeys.VERIFICATIONS;
    const { overdueBefore, atRiskBefore } = slaCutoffs(now, slaHoursFor(key));
    const count = (where: Prisma.VerificationWhereInput) =>
      this.prisma.verification.count({
        where: { ...VERIFICATION_QUEUE, ...where },
      });
    const [open, overdue, atRisk, rows] = await Promise.all([
      count({}),
      count({ createdAt: { lt: overdueBefore } }),
      count({ createdAt: { gte: overdueBefore, lt: atRiskBefore } }),
      this.prisma.verification.findMany({
        where: VERIFICATION_QUEUE,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: ADMIN_QUEUE_PREVIEW_LIMIT,
        select: {
          id: true,
          kind: true,
          createdAt: true,
          user: { select: APPLICANT_SELECT },
        },
      }),
    ]);
    const previews = rows.map((v) => ({
      id: v.id,
      label: applicantName(v.user) ?? "Unnamed applicant",
      detail: humanizeEnum(v.kind),
      since: v.createdAt,
      slaHours: slaHoursFor(key),
    }));
    const oldestSince = rows[0]?.createdAt ?? null;
    return toQueue(
      key,
      now,
      { open, overdue, atRisk, urgent: 0, oldestSince },
      previews,
    );
  }

  private async reports(now: Date): Promise<AdminQueue> {
    const key = AdminQueueKeys.REPORTS;
    const [counts, rows] = await Promise.all([
      this.reportCounts(now),
      this.prisma.report.findMany({
        where: REPORT_QUEUE,
        orderBy: [{ priority: "desc" }, { createdAt: "asc" }, { id: "asc" }],
        take: ADMIN_QUEUE_PREVIEW_LIMIT,
        select: {
          id: true,
          reason: true,
          subjectType: true,
          priority: true,
          status: true,
          createdAt: true,
        },
      }),
    ]);
    const previews = rows.map((r) => ({
      id: r.id,
      label: reportLabel(r),
      detail: `${humanizeEnum(r.priority)} priority${r.status === "REVIEWING" ? " · in review" : ""}`,
      since: r.createdAt,
      slaHours: slaHoursFor(key, r.priority),
    }));
    return toQueue(key, now, counts, previews);
  }

  /** URGENT reports wait against 4 h, every other priority against 24 h. */
  private async reportCounts(now: Date): Promise<QueueCounts> {
    const key = AdminQueueKeys.REPORTS;
    const urgentCut = slaCutoffs(now, slaHoursFor(key, URGENT));
    const normalCut = slaCutoffs(now, slaHoursFor(key));
    const count = (where: Prisma.ReportWhereInput) =>
      this.prisma.report.count({ where: { ...REPORT_QUEUE, ...where } });
    const urgentOnly = { priority: URGENT } as const;
    const notUrgent = { priority: { not: URGENT } } as const;
    const band = (cut: { overdueBefore: Date; atRiskBefore: Date }) => ({
      gte: cut.overdueBefore,
      lt: cut.atRiskBefore,
    });
    const [open, overdue, atRisk, urgent, oldest] = await Promise.all([
      count({}),
      count({
        OR: [
          { ...urgentOnly, createdAt: { lt: urgentCut.overdueBefore } },
          { ...notUrgent, createdAt: { lt: normalCut.overdueBefore } },
        ],
      }),
      count({
        OR: [
          { ...urgentOnly, createdAt: band(urgentCut) },
          { ...notUrgent, createdAt: band(normalCut) },
        ],
      }),
      count(urgentOnly),
      this.prisma.report.aggregate({
        where: REPORT_QUEUE,
        _min: { createdAt: true },
      }),
    ]);
    const oldestSince = oldest._min.createdAt ?? null;
    return { open, overdue, atRisk, urgent, oldestSince };
  }

  private async bookingAttention(now: Date): Promise<AdminQueue> {
    const key = AdminQueueKeys.BOOKING_ATTENTION;
    const { overdueBefore, atRiskBefore } = slaCutoffs(now, slaHoursFor(key));
    const count = (where: Prisma.BookingAttentionWhereInput) =>
      this.prisma.bookingAttention.count({
        where: { ...ATTENTION_QUEUE, ...where },
      });
    const [open, overdue, atRisk, rows] = await Promise.all([
      count({}),
      count({ createdAt: { lt: overdueBefore } }),
      count({ createdAt: { gte: overdueBefore, lt: atRiskBefore } }),
      this.prisma.bookingAttention.findMany({
        where: ATTENTION_QUEUE,
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: ADMIN_QUEUE_PREVIEW_LIMIT,
        select: {
          id: true,
          reason: true,
          createdAt: true,
          booking: {
            select: {
              role: {
                select: { title: true, project: { select: { title: true } } },
              },
            },
          },
        },
      }),
    ]);
    const previews = rows.map((a) => ({
      id: a.id,
      label: a.booking.role.project.title,
      detail: `${a.booking.role.title} · ${humanizeEnum(a.reason)}`,
      since: a.createdAt,
      slaHours: slaHoursFor(key),
    }));
    const oldestSince = rows[0]?.createdAt ?? null;
    return toQueue(
      key,
      now,
      { open, overdue, atRisk, urgent: 0, oldestSince },
      previews,
    );
  }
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
