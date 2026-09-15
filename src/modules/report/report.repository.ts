import { Injectable } from "@nestjs/common";
import type { Prisma, Report, ReportStatus } from "@prisma/client";

import { PrismaService } from "../../infra/prisma/prisma.service";

import type { ReportListFilter } from "./report.types";

@Injectable()
export class ReportRepository {
  constructor(private readonly prisma: PrismaService) {}

  findById(id: string): Promise<Report | null> {
    return this.prisma.report.findUnique({ where: { id } });
  }

  /** Used by dedup: same reporter + same subject + still OPEN. */
  findOpenByReporterAndSubject(
    reporterId: string,
    subjectType: Report["subjectType"],
    subjectId: string,
  ): Promise<Report | null> {
    return this.prisma.report.findFirst({
      where: {
        reporterId,
        subjectType,
        subjectId,
        status: "OPEN",
      },
    });
  }

  /** Used by auto-priority: count distinct OPEN reports against the same subject. */
  countOpenForSubject(
    subjectType: Report["subjectType"],
    subjectId: string,
  ): Promise<number> {
    return this.prisma.report.count({
      where: { subjectType, subjectId, status: "OPEN" },
    });
  }

  create(data: Prisma.ReportUncheckedCreateInput): Promise<Report> {
    return this.prisma.report.create({ data });
  }

  /** Used by auto-priority bump: when a 3rd OPEN report lands, the existing
   * NORMAL/HIGH rows on the same subject get bumped to HIGH so the queue
   * sort surfaces them together. */
  bumpPriorityForSubject(
    subjectType: Report["subjectType"],
    subjectId: string,
  ): Promise<{ count: number }> {
    return this.prisma.report.updateMany({
      where: {
        subjectType,
        subjectId,
        status: "OPEN",
        priority: "NORMAL",
      },
      data: { priority: "HIGH" },
    });
  }

  listForAdmin(filter: ReportListFilter): Promise<Report[]> {
    return this.prisma.report.findMany({
      where: {
        ...(filter.status ? { status: filter.status } : {}),
        ...(filter.priority ? { priority: filter.priority } : {}),
      },
      // Priority desc → URGENT/HIGH/NORMAL float to top, then oldest-first
      // within priority bucket so older complaints get worked first.
      orderBy: [{ priority: "desc" }, { createdAt: "asc" }, { id: "asc" }],
      take: filter.limit + 1,
      ...(filter.cursorId ? { cursor: { id: filter.cursorId }, skip: 1 } : {}),
    });
  }

  update(id: string, data: Prisma.ReportUpdateInput): Promise<Report> {
    return this.prisma.report.update({ where: { id }, data });
  }

  /**
   * Resolution actions: soft-delete the offending subject. Each branch
   * sets `deletedAt = now()` on the right table; messages don't have a
   * `deletedAt`, so we fall back to setting body to `[hidden]`.
   */
  async hideSubject(
    subjectType: Report["subjectType"],
    subjectId: string,
  ): Promise<void> {
    const now = new Date();
    switch (subjectType) {
      case "TALENT_PROFILE":
        await this.prisma.talentProfile.updateMany({
          where: { id: subjectId, deletedAt: null },
          data: { deletedAt: now },
        });
        return;
      case "PRODUCER_PROFILE":
        await this.prisma.producerProfile.updateMany({
          where: { id: subjectId, deletedAt: null },
          data: { deletedAt: now },
        });
        return;
      case "PROJECT":
        await this.prisma.project.updateMany({
          where: { id: subjectId, deletedAt: null },
          data: { deletedAt: now },
        });
        return;
      case "MESSAGE":
        // Messages don't carry `deletedAt`; redact the body so the thread
        // history stays intact for context but the offending content is gone.
        await this.prisma.message.updateMany({
          where: { id: subjectId },
          data: { body: "[hidden]" },
        });
        return;
    }
  }
}

// Re-export Prisma type for callers that don't want to import from @prisma/client.
export type { Report, ReportStatus };
