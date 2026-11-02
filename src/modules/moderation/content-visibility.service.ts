import { Injectable } from "@nestjs/common";

import {
  ErrorCodes,
  type ContentVisibilityView,
  type HideableSubjectType,
} from "@shared";

import { AppError, NotFoundError } from "../../common/errors/app-error";
import { PrismaService } from "../../infra/prisma/prisma.service";

import {
  ModerationNotifier,
  type ModeratedSubject,
} from "./moderation-notifier.service";

// =============================================================================
// ContentVisibilityService — the reversible takedown.
// -----------------------------------------------------------------------------
// Replaces the old `deletedAt` hide. Each transition is a conditional write
// (`updateMany where hiddenAt IS NULL` / `IS NOT NULL`), so two admins
// racing produce one winner and one 409; only the winner notifies the owner.
//
// Public reads filter on `hiddenAt IS NULL` in the owning modules: the
// open-role predicate (feed, role detail, ROLE_MATCHED), apply, talent
// search and the public talent and producer profiles.
// =============================================================================

export class ContentAlreadyHiddenError extends AppError {
  readonly code = ErrorCodes.CONTENT_ALREADY_HIDDEN;
  readonly status = 409;
}

export class ContentNotHiddenError extends AppError {
  readonly code = ErrorCodes.CONTENT_NOT_HIDDEN;
  readonly status = 409;
}

interface SubjectRow {
  ownerUserId: string;
  subject: ModeratedSubject;
  hiddenAt: Date | null;
  hiddenReason: string | null;
  hiddenBy: string | null;
}

export interface HideOptions {
  /**
   * Report resolution: a subject another report already took down is not a
   * failure — the decision "this should be hidden" is already true.
   */
  readonly tolerateAlreadyHidden?: boolean;
}

@Injectable()
export class ContentVisibilityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly notifier: ModerationNotifier,
  ) {}

  async hide(
    subjectType: HideableSubjectType,
    subjectId: string,
    adminUserId: string,
    reason: string,
    options: HideOptions = {},
  ): Promise<ContentVisibilityView> {
    const before = await this.load(subjectType, subjectId);
    const data = {
      hiddenAt: new Date(),
      hiddenBy: adminUserId,
      hiddenReason: reason,
    };
    const count = await this.write(subjectType, subjectId, true, data);
    if (count === 0) {
      if (options.tolerateAlreadyHidden) {
        return toView(
          subjectType,
          subjectId,
          await this.load(subjectType, subjectId),
        );
      }
      throw new ContentAlreadyHiddenError(
        "Already hidden",
        "This content is already hidden.",
      );
    }
    await this.notifier.contentHidden(
      before.ownerUserId,
      before.subject,
      reason,
    );
    return toView(subjectType, subjectId, { ...before, ...data });
  }

  async unhide(
    subjectType: HideableSubjectType,
    subjectId: string,
  ): Promise<ContentVisibilityView> {
    const before = await this.load(subjectType, subjectId);
    const data = { hiddenAt: null, hiddenBy: null, hiddenReason: null };
    const count = await this.write(subjectType, subjectId, false, data);
    if (count === 0) {
      throw new ContentNotHiddenError(
        "Not hidden",
        "This content is not hidden.",
      );
    }
    await this.notifier.contentRestored(before.ownerUserId, before.subject);
    return toView(subjectType, subjectId, { ...before, ...data });
  }

  /** Conditional write; returns 1 for the winner of a race, 0 otherwise. */
  private async write(
    subjectType: HideableSubjectType,
    id: string,
    hiding: boolean,
    data: {
      hiddenAt: Date | null;
      hiddenBy: string | null;
      hiddenReason: string | null;
    },
  ): Promise<number> {
    const where = { id, hiddenAt: hiding ? null : { not: null } };
    switch (subjectType) {
      case "PROJECT":
        return (await this.prisma.project.updateMany({ where, data })).count;
      case "TALENT_PROFILE":
        return (await this.prisma.talentProfile.updateMany({ where, data }))
          .count;
      case "PRODUCER_PROFILE":
        return (await this.prisma.producerProfile.updateMany({ where, data }))
          .count;
    }
  }

  private async load(
    subjectType: HideableSubjectType,
    id: string,
  ): Promise<SubjectRow> {
    const select = {
      hiddenAt: true,
      hiddenReason: true,
      hiddenBy: true,
    } as const;
    switch (subjectType) {
      case "PROJECT": {
        const row = await this.prisma.project.findUnique({
          where: { id },
          select: {
            ...select,
            title: true,
            producer: { select: { userId: true } },
          },
        });
        if (!row) break;
        return {
          ...row,
          ownerUserId: row.producer.userId,
          subject: { kind: "PROJECT", projectId: id, title: row.title },
        };
      }
      case "TALENT_PROFILE": {
        const row = await this.prisma.talentProfile.findUnique({
          where: { id },
          select: { ...select, userId: true },
        });
        if (!row) break;
        return {
          ...row,
          ownerUserId: row.userId,
          subject: { kind: "TALENT_PROFILE", talentId: id },
        };
      }
      case "PRODUCER_PROFILE": {
        const row = await this.prisma.producerProfile.findUnique({
          where: { id },
          select: { ...select, userId: true },
        });
        if (!row) break;
        return {
          ...row,
          ownerUserId: row.userId,
          subject: { kind: "PRODUCER_PROFILE", producerId: id },
        };
      }
    }
    throw new NotFoundError("Report subject not found");
  }
}

function toView(
  subjectType: HideableSubjectType,
  subjectId: string,
  row: Pick<SubjectRow, "hiddenAt" | "hiddenReason" | "hiddenBy">,
): ContentVisibilityView {
  return {
    subjectType,
    subjectId,
    hiddenAt: row.hiddenAt?.toISOString() ?? null,
    hiddenReason: row.hiddenReason,
    hiddenBy: row.hiddenBy,
  };
}
