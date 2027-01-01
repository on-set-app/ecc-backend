import { Injectable } from "@nestjs/common";
import type { Prisma, Report, ReportStatus } from "@prisma/client";

import type { AdminReportSubject } from "@shared";

import {
  lockAccountScope,
  storedRateLimited,
  storedRateLookback,
  storedRateRetryAfter,
  type StoredRateWindow,
} from "../../common/rate-limit/stored-rate-limit";
import { PrismaService } from "../../infra/prisma/prisma.service";
import {
  recordActionConsents,
  type ConsentWrite,
} from "../consent/consent-write";
import { CONTACT_REDACTION_MARKER } from "../moderation/moderation.constants";

import type { ReportListFilter } from "./report.types";

/** UX phase B8: the subject types that point at something (not GENERAL). */
export type ReportTargetType = Exclude<Report["subjectType"], "GENERAL">;

@Injectable()
export class ReportRepository {
  constructor(private readonly prisma: PrismaService) {}

  findById(id: string): Promise<Report | null> {
    return this.prisma.report.findUnique({ where: { id } });
  }

  /**
   * Q1.8 (QA F-20): the person behind a subject, or null when the subject
   * does not exist. SYSTEM messages have no author, hence ownerUserId null.
   */
  async findSubjectOwner(
    subjectType: ReportTargetType,
    subjectId: string,
  ): Promise<{ ownerUserId: string | null } | null> {
    switch (subjectType) {
      case "TALENT_PROFILE": {
        const row = await this.prisma.talentProfile.findUnique({
          where: { id: subjectId },
          select: { userId: true },
        });
        return row ? { ownerUserId: row.userId } : null;
      }
      case "PRODUCER_PROFILE": {
        const row = await this.prisma.producerProfile.findUnique({
          where: { id: subjectId },
          select: { userId: true },
        });
        return row ? { ownerUserId: row.userId } : null;
      }
      case "PROJECT": {
        const row = await this.prisma.project.findUnique({
          where: { id: subjectId },
          select: { producer: { select: { userId: true } } },
        });
        return row ? { ownerUserId: row.producer.userId } : null;
      }
      case "MESSAGE": {
        const row = await this.prisma.message.findUnique({
          where: { id: subjectId },
          select: { fromId: true },
        });
        return row ? { ownerUserId: row.fromId } : null;
      }
    }
  }

  /** Used by dedup: same reporter + same subject + still OPEN. */
  findOpenByReporterAndSubject(
    reporterId: string,
    subjectType: ReportTargetType,
    subjectId: string,
  ): Promise<Report | null> {
    return this.prisma.report.findFirst({
      where: {
        reporterId,
        subjectType,
        subjectId,
        // Matches the partial unique index Report_reporter_subject_open_key.
        status: { in: ["OPEN", "REVIEWING"] },
      },
    });
  }

  /** Used by auto-priority: count distinct OPEN reports against the same subject. */
  countOpenForSubject(
    subjectType: ReportTargetType,
    subjectId: string,
  ): Promise<number> {
    return this.prisma.report.count({
      where: { subjectType, subjectId, status: "OPEN" },
    });
  }

  /**
   * Create a report, after the auto-priority bump of the subject's other
   * open reports when `bumpSubject` says so. UX phase B5: with ticks, the
   * bump, the report and the ticks are one transaction, so a failed tick
   * write undoes all three. Without ticks (old builds) it is the plain
   * bump-then-create it always was.
   */
  async create(
    data: Prisma.ReportUncheckedCreateInput & {
      subjectType: ReportTargetType;
      subjectId: string;
    },
    consents: ConsentWrite,
    bumpSubject: boolean,
  ): Promise<Report> {
    if (consents.items.length === 0) {
      if (bumpSubject) {
        await this.bumpPriorityForSubject(data.subjectType, data.subjectId);
      }
      return this.prisma.report.create({ data });
    }
    return this.prisma.$transaction(async (tx) => {
      if (bumpSubject) {
        await bumpPriority(tx, data.subjectType, data.subjectId);
      }
      const created = await tx.report.create({ data });
      await recordActionConsents(tx, consents, {
        type: "REPORT",
        id: created.id,
      });
      return created;
    });
  }

  /**
   * UX phase B8: a GENERAL report (no subject), its required tick and the
   * reporter's GENERAL-report limit, in one transaction. Under the
   * reporter's advisory lock the count of their GENERAL reports inside each
   * window is read first; over a limit it throws the 429 and writes nothing.
   * No subject means no dedup, no subject count and no bump.
   */
  async createGeneral(
    data: Omit<
      Prisma.ReportUncheckedCreateInput,
      "subjectType" | "subjectId"
    > & { reporterId: string },
    consents: ConsentWrite,
    limits: readonly StoredRateWindow[],
    now: Date = new Date(),
  ): Promise<Report> {
    const lookback = storedRateLookback(limits);
    return this.prisma.$transaction(async (tx) => {
      await lockAccountScope(tx, "report-general", data.reporterId);
      const recent = await tx.report.findMany({
        where: {
          reporterId: data.reporterId,
          subjectType: "GENERAL",
          createdAt: { gt: new Date(now.getTime() - lookback.windowMs) },
        },
        orderBy: { createdAt: "desc" },
        take: lookback.take,
        select: { createdAt: true },
      });
      const retryAfter = storedRateRetryAfter(
        recent.map((r) => r.createdAt),
        limits,
        now,
      );
      if (retryAfter !== null) throw storedRateLimited(retryAfter);
      const created = await tx.report.create({
        data: { ...data, subjectType: "GENERAL", subjectId: null },
      });
      await recordActionConsents(tx, consents, {
        type: "REPORT",
        id: created.id,
      });
      return created;
    });
  }

  /** Used by auto-priority bump: when a 3rd OPEN report lands, the existing
   * NORMAL/HIGH rows on the same subject get bumped to HIGH so the queue
   * sort surfaces them together. */
  bumpPriorityForSubject(
    subjectType: ReportTargetType,
    subjectId: string,
  ): Promise<{ count: number }> {
    return bumpPriority(this.prisma, subjectType, subjectId);
  }

  update(id: string, data: Prisma.ReportUpdateInput): Promise<Report> {
    return this.prisma.report.update({ where: { id }, data });
  }

  /**
   * QA 2026-11-02: claim the decision. A conditional write on the
   * still-undecided statuses, so of N parallel resolves exactly one gets
   * count 1 and runs side effects; the rest see 0 and answer 409.
   */
  async claimResolution(
    id: string,
    data: {
      status: "RESOLVED" | "DISMISSED";
      resolvedBy: string;
      resolutionNote: string | null;
    },
  ): Promise<boolean> {
    const { count } = await this.prisma.report.updateMany({
      where: { id, status: { in: ["OPEN", "REVIEWING"] } },
      data: { ...data, resolvedAt: new Date() },
    });
    return count === 1;
  }

  /**
   * Messages have no hide state, so "Hide the subject" on a MESSAGE redacts
   * the body in place; the thread keeps its shape for context.
   */
  async redactMessage(
    messageId: string,
  ): Promise<{ fromId: string | null; threadId: string } | null> {
    const message = await this.prisma.message.findUnique({
      where: { id: messageId },
      select: { fromId: true, threadId: true },
    });
    if (!message) return null;
    await this.prisma.message.updateMany({
      where: { id: messageId },
      data: { body: CONTACT_REDACTION_MARKER },
    });
    return message;
  }

  /** One report with the reporter's public identity (admin report link). */
  findForAdminWithReporter(id: string): Promise<ReportWithReporter | null> {
    return this.prisma.report.findUnique({
      where: { id },
      include: { reporter: { select: REPORTER_SELECT } },
    });
  }

  /** Admin queue rows with the reporter's public identity. */
  listForAdminWithReporter(
    filter: ReportListFilter,
  ): Promise<ReportWithReporter[]> {
    return this.prisma.report.findMany({
      where: {
        ...(filter.status ? { status: filter.status } : {}),
        ...(filter.priority ? { priority: filter.priority } : {}),
        ...(filter.source ? { source: filter.source } : {}),
      },
      // Priority desc → URGENT/HIGH/NORMAL float to top, then oldest-first
      // within priority bucket so older complaints get worked first.
      orderBy: [{ priority: "desc" }, { createdAt: "asc" }, { id: "asc" }],
      take: filter.limit + 1,
      ...(filter.cursorId ? { cursor: { id: filter.cursorId }, skip: 1 } : {}),
      include: { reporter: { select: REPORTER_SELECT } },
    });
  }

  /**
   * One preview per subject on the page, batched per subject type so a page
   * of 50 reports costs at most four reads. GENERAL rows have no subject and
   * add nothing (UX phase B8).
   */
  async describeSubjects(
    rows: readonly Pick<Report, "subjectType" | "subjectId">[],
  ): Promise<Map<string, AdminReportSubject>> {
    const ids = (type: ReportTargetType) => [
      ...new Set(
        rows.flatMap((r) =>
          r.subjectType === type && r.subjectId !== null ? [r.subjectId] : [],
        ),
      ),
    ];
    const [talents, producers, projects, messages] = await Promise.all([
      this.prisma.talentProfile.findMany({
        where: { id: { in: ids("TALENT_PROFILE") } },
        select: {
          id: true,
          userId: true,
          displayName: true,
          bio: true,
          hiddenAt: true,
        },
      }),
      this.prisma.producerProfile.findMany({
        where: { id: { in: ids("PRODUCER_PROFILE") } },
        select: {
          id: true,
          userId: true,
          companyName: true,
          companyType: true,
          hiddenAt: true,
        },
      }),
      this.prisma.project.findMany({
        where: { id: { in: ids("PROJECT") } },
        select: {
          id: true,
          title: true,
          description: true,
          hiddenAt: true,
          producer: { select: { userId: true } },
        },
      }),
      this.prisma.message.findMany({
        where: { id: { in: ids("MESSAGE") } },
        select: {
          id: true,
          fromId: true,
          body: true,
          // Update 5: the sender's edits and delete, for the admin only.
          editedAt: true,
          deletedAt: true,
          deletedBody: true,
          edits: {
            orderBy: { replacedAt: "asc" },
            select: { body: true, replacedAt: true },
          },
        },
      }),
    ]);

    const out = new Map<string, AdminReportSubject>();
    for (const t of talents) {
      out.set(subjectKey("TALENT_PROFILE", t.id), {
        exists: true,
        title: t.displayName,
        excerpt: excerpt(t.bio),
        ownerUserId: t.userId,
        projectId: null,
        hiddenAt: t.hiddenAt?.toISOString() ?? null,
      });
    }
    for (const p of producers) {
      out.set(subjectKey("PRODUCER_PROFILE", p.id), {
        exists: true,
        title: p.companyName,
        excerpt: p.companyType,
        ownerUserId: p.userId,
        projectId: null,
        hiddenAt: p.hiddenAt?.toISOString() ?? null,
      });
    }
    for (const p of projects) {
      out.set(subjectKey("PROJECT", p.id), {
        exists: true,
        title: p.title,
        excerpt: excerpt(p.description),
        ownerUserId: p.producer.userId,
        projectId: p.id,
        hiddenAt: p.hiddenAt?.toISOString() ?? null,
      });
    }
    for (const m of messages) {
      out.set(subjectKey("MESSAGE", m.id), {
        exists: true,
        title: null,
        // Update 5: a deleted message's text left `body`; the admin still
        // sees what was reported.
        excerpt: excerpt(m.deletedAt ? m.deletedBody : m.body),
        ownerUserId: m.fromId,
        projectId: null,
        hiddenAt: null,
        message: {
          editedAt: m.editedAt?.toISOString() ?? null,
          deletedAt: m.deletedAt?.toISOString() ?? null,
          deletedText: m.deletedAt ? m.deletedBody : null,
          previousTexts: m.edits.map((e) => ({
            text: e.body,
            replacedAt: e.replacedAt.toISOString(),
          })),
        },
      });
    }
    return out;
  }
}

const REPORTER_SELECT = {
  id: true,
  role: true,
  phone: true,
  fullName: true,
  talentProfile: { select: { displayName: true } },
  producerProfile: { select: { companyName: true } },
} satisfies Prisma.UserSelect;

export type ReportWithReporter = Report & {
  reporter: Prisma.UserGetPayload<{ select: typeof REPORTER_SELECT }>;
};

const EXCERPT_MAX = 280;

export function subjectKey(type: string, id: string): string {
  return `${type}:${id}`;
}

export const MISSING_SUBJECT: AdminReportSubject = {
  exists: false,
  title: null,
  excerpt: null,
  ownerUserId: null,
  projectId: null,
  hiddenAt: null,
};

/** The auto-priority bump, on the pool or inside a transaction. */
function bumpPriority(
  db: Pick<Prisma.TransactionClient, "report">,
  subjectType: ReportTargetType,
  subjectId: string,
): Promise<{ count: number }> {
  return db.report.updateMany({
    where: {
      subjectType,
      subjectId,
      status: "OPEN",
      priority: "NORMAL",
    },
    data: { priority: "HIGH" },
  });
}

function excerpt(text: string | null | undefined): string | null {
  if (!text) return null;
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > EXCERPT_MAX ? `${flat.slice(0, EXCERPT_MAX)}…` : flat;
}

// Re-export Prisma type for callers that don't want to import from @prisma/client.
export type { Report, ReportStatus };
