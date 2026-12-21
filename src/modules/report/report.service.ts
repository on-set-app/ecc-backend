import { Injectable } from "@nestjs/common";
import { type Report } from "@prisma/client";

import type {
  AdminReportListResult,
  AdminReportSubject,
  AdminReportView,
  CreateReportInput,
  ReportListQuery,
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

import { consentWrite } from "../consent/consent-write";
import { ContentVisibilityService } from "../moderation/content-visibility.service";
import { ModerationNotifier } from "../moderation/moderation-notifier.service";

import { toAdminReportFields, toReportView } from "./report.mapper";
import {
  MISSING_SUBJECT,
  ReportRepository,
  subjectKey,
  type ReportWithReporter,
} from "./report.repository";
import { autoReportPriority } from "./report-rules";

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
// QA 2026-11-02: the decision is claimed with a conditional write (one
// winner under parallel resolves); HIDE is the reversible hidden state, not
// deletedAt; WARN notifies the subject; the reporter hears the outcome.
//
// Auto-priority on submit: see report-rules.ts (shared with the block path).
// =============================================================================

@Injectable()
export class ReportService {
  constructor(
    private readonly repo: ReportRepository,
    private readonly visibility: ContentVisibilityService,
    private readonly notifier: ModerationNotifier,
  ) {}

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
    const { priority, bumpSubject } = autoReportPriority(
      input.reason,
      existingOpenCount,
    );

    try {
      // UX phase B5: a new report stores the tick with it, and the bump of
      // the subject's other open reports moved into the same write (one
      // transaction when there is a tick). The idempotent answers (the
      // existing open report, above and below) store none: the tick was
      // stored with that report.
      const created = await this.repo.create(
        {
          reporterId,
          subjectType: input.subjectType,
          subjectId: input.subjectId,
          reason: input.reason,
          notes: sanitized.body,
          flagged,
          priority,
        },
        consentWrite(reporterId, input.consents),
        bumpSubject,
      );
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

  async listForAdmin(query: ReportListQuery): Promise<AdminReportListResult> {
    const cursorId = decodeCursor(query.cursor)?.id;
    const rows = await this.repo.listForAdminWithReporter({
      status: query.status,
      priority: query.priority,
      source: query.source,
      cursorId,
      limit: query.limit,
    });
    const hasMore = rows.length > query.limit;
    const items = hasMore ? rows.slice(0, query.limit) : rows;
    const nextCursor =
      hasMore && items.length > 0
        ? encodeCursor({ id: items[items.length - 1].id })
        : null;
    const subjects = await this.repo.describeSubjects(items);
    return {
      items: items.map((row) => toAdminReport(row, subjects)),
      nextCursor,
    };
  }

  /**
   * Round 4 set 3: one report in the queue's row shape, whatever its status,
   * so an admin link (a talent block's report) opens it directly.
   */
  async getForAdmin(reportId: string): Promise<AdminReportView> {
    const row = await this.repo.findForAdminWithReporter(reportId);
    if (!row) throw new NotFoundError("Report not found");
    const subjects = await this.repo.describeSubjects([row]);
    return toAdminReport(row, subjects);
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
      throw alreadyResolved(existing);
    }

    // Q1.8 (QA A-02): hiding or warning nothing must not read as resolved,
    // so the subject is checked before the decision is claimed.
    const owner =
      input.action === "DISMISS"
        ? null
        : await this.repo.findSubjectOwner(
            existing.subjectType,
            existing.subjectId,
          );
    if (input.action !== "DISMISS" && owner === null) {
      throw new NotFoundError("Report subject not found");
    }

    const won = await this.repo.claimResolution(reportId, {
      status: input.action === "DISMISS" ? "DISMISSED" : "RESOLVED",
      resolvedBy: adminUserId,
      resolutionNote: input.resolutionNote ?? null,
    });
    if (!won) throw alreadyResolved(await this.repo.findById(reportId));

    // Side effects for the winner only.
    await this.applyAction(
      existing,
      adminUserId,
      input,
      owner?.ownerUserId ?? null,
    );
    await this.notifier.reportResolved(existing.reporterId, reportId);

    const updated = await this.repo.findById(reportId);
    if (!updated) throw new NotFoundError("Report not found");
    return toReportView(updated);
  }

  private async applyAction(
    report: Report,
    adminUserId: string,
    input: ResolveReportInput,
    ownerUserId: string | null,
  ): Promise<void> {
    const reason = input.reason ?? undefined;
    switch (input.action) {
      case "DISMISS":
        return;
      case "RESOLVE_WARN":
        if (ownerUserId) {
          await this.notifier.warning(ownerUserId, report.id, reason);
        }
        return;
      case "RESOLVE_HIDE_SUBJECT":
        if (report.subjectType === "MESSAGE") {
          const message = await this.repo.redactMessage(report.subjectId);
          if (message?.fromId) {
            await this.notifier.contentHidden(
              message.fromId,
              {
                kind: "MESSAGE",
                messageId: report.subjectId,
                threadId: message.threadId,
              },
              reason,
            );
          }
          return;
        }
        await this.visibility.hide(
          report.subjectType,
          report.subjectId,
          adminUserId,
          reason ?? "",
          { tolerateAlreadyHidden: true },
        );
        return;
    }
  }
}

function alreadyResolved(report: Report | null): ReportAlreadyResolvedError {
  const status = report?.status ?? "RESOLVED";
  return new ReportAlreadyResolvedError(
    "Report already resolved",
    `This report was ${status.toLowerCase()} on ${report?.resolvedAt?.toISOString() ?? "an earlier date"}.`,
    { status },
  );
}

/** One admin queue row: the report, the reporter and the subject preview. */
function toAdminReport(
  row: ReportWithReporter,
  subjects: ReadonlyMap<string, AdminReportSubject>,
): AdminReportView {
  return {
    ...toReportView(row),
    ...toAdminReportFields(row),
    reporter: reporterOf(row),
    subject:
      subjects.get(subjectKey(row.subjectType, row.subjectId)) ??
      MISSING_SUBJECT,
  };
}

function reporterOf(row: ReportWithReporter): AdminReportView["reporter"] {
  const r = row.reporter;
  return {
    userId: r.id,
    role: r.role,
    displayName:
      r.talentProfile?.displayName ??
      r.producerProfile?.companyName ??
      r.fullName ??
      null,
    phone: r.phone,
  };
}
