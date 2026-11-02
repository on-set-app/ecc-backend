import { Injectable } from "@nestjs/common";
import type { ReportPriority } from "@prisma/client";

import type {
  CreateReportInput,
  ReportListQuery,
  ReportListResult,
  ReportView,
  ResolveReportInput,
} from "@shared";

import { NotFoundError } from "../../common/errors/app-error";
import {
  ReportAlreadyResolvedError,
  ReportSubjectInvalidError,
} from "../../common/errors/domain-errors";
import { decodeCursor, encodeCursor } from "../../common/pagination/cursor";
import { sanitizeMessageBody } from "../../common/anti-leakage/anti-leakage";
import { isUniqueViolation } from "../../common/errors/prisma-errors";

import { toReportView } from "./report.mapper";
import { ReportRepository } from "./report.repository";

// =============================================================================
// ReportService — Phase 1 of the Reports + safety queue feature.
// -----------------------------------------------------------------------------
// User-facing: submit a report. Idempotent — same (reporter, subject) while
// OPEN or REVIEWING returns the existing report instead of a duplicate.
//
// Admin-facing: list the queue (sorted by priority desc, oldest-first
// within priority), mark REVIEWING, resolve via DISMISS / HIDE_SUBJECT /
// WARN. Resolution actions log to AuditLog (Phase 2 wire-up).
//
// Auto-priority on submit:
//   - MINOR_SAFETY → URGENT (always)
//   - 3rd+ OPEN report on same subject → HIGH (also bumps existing
//     NORMAL rows on the same subject so the queue groups them)
// =============================================================================

const HIGH_PRIORITY_REPORT_THRESHOLD = 3;

@Injectable()
export class ReportService {
  constructor(private readonly repo: ReportRepository) {}

  async submit(
    reporterId: string,
    input: CreateReportInput,
  ): Promise<ReportView> {
    // Q1.8 (QA F-20): a report needs a real subject that is not the reporter.
    const subject = await this.repo.findSubjectOwner(
      input.subjectType,
      input.subjectId,
    );
    if (!subject) throw new NotFoundError("Report subject not found");
    if (subject.ownerUserId === reporterId) {
      throw new ReportSubjectInvalidError("You cannot report yourself");
    }

    // Dedup: same reporter + subject while still open (OPEN or REVIEWING)
    // → return existing.
    const existing = await this.repo.findOpenByReporterAndSubject(
      reporterId,
      input.subjectType,
      input.subjectId,
    );
    if (existing) {
      return toReportView(existing);
    }

    // Anti-leakage on the optional notes — same filter the messaging
    // module uses. We don't block the report; we just flag it so the
    // admin queue can surface "user typed off-platform contact in the
    // complaint" as a signal.
    const sanitized = input.notes
      ? sanitizeMessageBody(input.notes)
      : { body: null, detected: [] as readonly string[] };
    const flagged = sanitized.detected.length > 0;

    // Compute priority. MINOR_SAFETY always wins. Otherwise, count the
    // existing OPEN reports against this subject — if this submission
    // brings the total to >= threshold, mark HIGH and bump existing rows.
    const existingOpenCount = await this.repo.countOpenForSubject(
      input.subjectType,
      input.subjectId,
    );
    let priority: ReportPriority = "NORMAL";
    if (input.reason === "MINOR_SAFETY") {
      priority = "URGENT";
    } else if (existingOpenCount + 1 >= HIGH_PRIORITY_REPORT_THRESHOLD) {
      priority = "HIGH";
      await this.repo.bumpPriorityForSubject(
        input.subjectType,
        input.subjectId,
      );
    }

    try {
      const created = await this.repo.create({
        reporterId,
        subjectType: input.subjectType,
        subjectId: input.subjectId,
        reason: input.reason,
        notes: sanitized.body,
        flagged,
        priority,
      });
      return toReportView(created);
    } catch (err) {
      // QA 2026-11-02: parallel submits all passed the dedup read above. The
      // partial unique index on (reporter, subject) WHERE OPEN/REVIEWING
      // admits one; the rest get the same idempotent answer as a resubmit.
      if (!isUniqueViolation(err)) throw err;
      const winner = await this.repo.findOpenByReporterAndSubject(
        reporterId,
        input.subjectType,
        input.subjectId,
      );
      if (!winner) throw err;
      return toReportView(winner);
    }
  }

  async listForAdmin(query: ReportListQuery): Promise<ReportListResult> {
    const cursorId = decodeCursor(query.cursor)?.id;
    const rows = await this.repo.listForAdmin({
      status: query.status,
      priority: query.priority,
      cursorId,
      limit: query.limit,
    });
    const hasMore = rows.length > query.limit;
    const items = hasMore ? rows.slice(0, query.limit) : rows;
    const nextCursor =
      hasMore && items.length > 0
        ? encodeCursor({ id: items[items.length - 1].id })
        : null;
    return {
      items: items.map(toReportView),
      nextCursor,
    };
  }

  async markReviewing(reportId: string): Promise<ReportView> {
    const existing = await this.repo.findById(reportId);
    if (!existing) throw new NotFoundError("Report not found");
    if (existing.status !== "OPEN") {
      // Idempotent: re-marking a report that's already past OPEN is a no-op.
      return toReportView(existing);
    }
    const updated = await this.repo.update(reportId, { status: "REVIEWING" });
    return toReportView(updated);
  }

  async resolve(
    reportId: string,
    adminUserId: string,
    input: ResolveReportInput,
  ): Promise<ReportView> {
    const existing = await this.repo.findById(reportId);
    if (!existing) throw new NotFoundError("Report not found");
    // Q1.8 (QA A-01): a decision is written once. Re-resolving rewrote a
    // HIDE into DISMISSED while the subject stayed hidden.
    if (existing.status === "RESOLVED" || existing.status === "DISMISSED") {
      throw new ReportAlreadyResolvedError(
        "Report already resolved",
        `This report was ${existing.status.toLowerCase()} on ${existing.resolvedAt?.toISOString() ?? "an earlier date"}.`,
        { status: existing.status },
      );
    }

    if (input.action === "RESOLVE_HIDE_SUBJECT") {
      await this.repo.hideSubject(existing.subjectType, existing.subjectId);
    }
    // RESOLVE_WARN action is purely AuditLog-side (handled by the controller
    // layer in Phase 2 since it owns the AuditLog write). No subject mutation.

    const finalStatus = input.action === "DISMISS" ? "DISMISSED" : "RESOLVED";
    const updated = await this.repo.update(reportId, {
      status: finalStatus,
      resolvedAt: new Date(),
      resolver: { connect: { id: adminUserId } },
      resolutionNote: input.resolutionNote ?? null,
    });
    return toReportView(updated);
  }
}
