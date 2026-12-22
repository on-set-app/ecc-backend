import { Injectable } from "@nestjs/common";

import type {
  AdminSupportRequestListQuery,
  AdminSupportRequestListResult,
  AdminSupportRequestView,
  CreateSupportRequestInput,
  ResolveSupportRequestInput,
  SupportRequestView,
} from "@shared";

import { sanitizeMessageBody } from "../../common/anti-leakage/anti-leakage";
import { NotFoundError } from "../../common/errors/app-error";
import { decodeCursor, encodeCursor } from "../../common/pagination/cursor";

import { SUPPORT_REQUEST_LIMITS } from "./support.constants";
import {
  toAdminSupportRequestView,
  toSupportRequestView,
} from "./support.mapper";
import { SupportRepository } from "./support.repository";

// =============================================================================
// SupportService — UX phase B8 (docs/ux-phase/B8-settings.md).
// -----------------------------------------------------------------------------
// App: an account files a support request (subject + message). Both are free
// text the back office reads, so they get the platform's one contact-detail
// redaction (the bio's), and `flagged` records that something was redacted,
// as a report does for its notes. Limited per account (support.constants).
//
// Admin: list, read, resolve. Resolving is idempotent: the first resolution
// (time, admin, note) stays, and only that call writes an AuditLog row.
// No notification to the requester: there is no notification type for it,
// and an installed build would not know a new one.
// =============================================================================

export interface SupportResolution {
  readonly view: AdminSupportRequestView;
  /** False when the request was already resolved: nothing was written. */
  readonly changed: boolean;
}

@Injectable()
export class SupportService {
  constructor(private readonly repo: SupportRepository) {}

  async submit(
    userId: string,
    input: CreateSupportRequestInput,
  ): Promise<SupportRequestView> {
    const subject = sanitizeMessageBody(input.subject);
    const message = sanitizeMessageBody(input.message);
    const created = await this.repo.createWithinLimits(
      {
        userId,
        subject: subject.body,
        message: message.body,
        flagged: subject.detected.length > 0 || message.detected.length > 0,
      },
      SUPPORT_REQUEST_LIMITS,
    );
    return toSupportRequestView(created);
  }

  async listForAdmin(
    query: AdminSupportRequestListQuery,
  ): Promise<AdminSupportRequestListResult> {
    const cursorId = decodeCursor(query.cursor)?.id;
    const rows = await this.repo.listForAdmin({
      status: query.status,
      cursorId,
      limit: query.limit,
    });
    const hasMore = rows.length > query.limit;
    const items = hasMore ? rows.slice(0, query.limit) : rows;
    const nextCursor =
      hasMore && items.length > 0
        ? encodeCursor({ id: items[items.length - 1].id })
        : null;
    return { items: items.map(toAdminSupportRequestView), nextCursor };
  }

  async getForAdmin(id: string): Promise<AdminSupportRequestView> {
    const row = await this.repo.findForAdmin(id);
    if (!row) throw new NotFoundError("Support request not found");
    return toAdminSupportRequestView(row);
  }

  async resolve(
    id: string,
    adminUserId: string,
    input: ResolveSupportRequestInput,
  ): Promise<SupportResolution> {
    const existing = await this.repo.findForAdmin(id);
    if (!existing) throw new NotFoundError("Support request not found");
    const changed =
      existing.status === "OPEN" &&
      (await this.repo.claimResolution(id, {
        resolvedBy: adminUserId,
        resolutionNote: input.note ? input.note : null,
      }));
    return { view: await this.getForAdmin(id), changed };
  }
}
