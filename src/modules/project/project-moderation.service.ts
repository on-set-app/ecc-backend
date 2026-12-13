import { Injectable } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import type { Prisma } from "@prisma/client";

import {
  Events,
  hiddenFilterValue,
  type AdminProjectListItem,
  type AdminProjectListQuery,
  type ProjectApprovedPayload,
  type ProjectView,
  type RejectProjectInput,
} from "@shared";

import { NotFoundError } from "../../common/errors/app-error";
import {
  ProducerVerificationRequiredError,
  ProjectInvalidTransitionError,
} from "../../common/errors/domain-errors";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { ModerationNotifier } from "../moderation/moderation-notifier.service";
import { ProducerVerificationService } from "../verification/producer-verification.service";

import { assertDeadlineForFirstPublish } from "./apply-deadline.rules";
import { buildApprovedSnapshot } from "./project-review-diff";
import { toProjectView, type ProjectWithRoles } from "./project.mapper";
import { emitSettled } from "../../common/events/emit-settled";

const WITH_ROLES = {
  roles: { orderBy: { createdAt: "asc" } },
} satisfies Prisma.ProjectInclude;

// =============================================================================
// ProjectModerationService — the admin decision on a project (QA 2026-11-02).
// -----------------------------------------------------------------------------
// Supersedes ProjectService.approve/reject for the admin surface. Every
// decision is a status-guarded write (`updateMany where status =
// PENDING_REVIEW`): of N parallel calls exactly one updates a row, and only
// that one runs side effects (producer unlock, ROLE_MATCHED fan-out event,
// producer notification, audit row in the controller). Losers get 409.
// =============================================================================
@Injectable()
export class ProjectModerationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventEmitter2,
    private readonly notifier: ModerationNotifier,
    private readonly producerVerification: ProducerVerificationService,
  ) {}

  /**
   * The queue, oldest first. `updatedAt` rather than `createdAt`: a live
   * project sent back to review by an edit joins the queue when it was
   * edited, not when it was first drafted months ago.
   */
  async listForAdmin(
    query: AdminProjectListQuery,
  ): Promise<AdminProjectListItem[]> {
    const hidden = hiddenFilterValue(query.hidden);
    const rows = await this.prisma.project.findMany({
      where: {
        deletedAt: null,
        ...(query.status ? { status: query.status } : {}),
        ...(hidden === undefined
          ? {}
          : { hiddenAt: hidden ? { not: null } : null }),
      },
      // The review queue waits from submittedAt (same as the metrics queue);
      // other statuses keep "last change" order.
      orderBy:
        query.status === "PENDING_REVIEW"
          ? [
              { submittedAt: { sort: "asc", nulls: "last" } },
              { updatedAt: "asc" },
              { id: "asc" },
            ]
          : [{ updatedAt: "asc" }, { id: "asc" }],
      include: WITH_ROLES,
    });
    return rows.map(toListItem);
  }

  async approve(projectId: string, adminUserId: string): Promise<ProjectView> {
    const project = await this.expectPendingReview(projectId);
    const moderatedAt = new Date();
    // Round 4 (G), owner decision: never publish a casting call talent can't
    // apply to. A first publish re-runs the submit deadline rules — the
    // review may outlast a deadline that was fine at submit — before
    // anything is written. A re-approval (firstPublishedAt set) is not
    // gated: a legacy live project with a past or missing deadline must stay
    // re-approvable after an edit. While PENDING_REVIEW neither the deadline
    // nor firstPublishedAt can move, so the read above is still current.
    if (project.firstPublishedAt === null) {
      // Round 4 set 2 (owner Q4/Q5): a project goes live for the first time
      // only while its producer's business verification is APPROVED. The
      // producer could submit it unverified; this is where it waits. Checked
      // before the deadline rules: verification is the thing to fix first.
      // A re-approval of a project that was live once is not gated — live
      // projects stay live and editable after an approval expires.
      await this.assertProducerVerified(project.producerId, moderatedAt);
      assertDeadlineForFirstPublish(
        {
          applyDeadline: project.applyDeadline,
          shootStart: project.shootStart,
        },
        moderatedAt,
      );
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.project.updateMany({
        where: { id: projectId, status: "PENDING_REVIEW", deletedAt: null },
        data: {
          status: "PUBLISHED",
          moderatedAt,
          moderatedBy: adminUserId,
          rejectionReason: null,
          // Set once, never cleared: "was ever public" is what makes a
          // project undeletable (projects slice, QA 2026-11-02 P0).
          ...(project.firstPublishedAt === null
            ? { firstPublishedAt: moderatedAt }
            : {}),
          approvedSnapshot: buildApprovedSnapshot(
            project,
            moderatedAt,
          ) as unknown as Prisma.InputJsonValue,
        },
      });
      if (count === 0) throw notPending();

      // firstProjectApprovedAt is a one-way unlock marker: set on the FIRST
      // approval only. canSearchTalent true→true is a no-op afterwards.
      await tx.producerProfile.updateMany({
        where: { id: project.producerId, firstProjectApprovedAt: null },
        data: { firstProjectApprovedAt: moderatedAt },
      });
      await tx.producerProfile.update({
        where: { id: project.producerId },
        data: { canSearchTalent: true },
      });
      return tx.project.findUniqueOrThrow({
        where: { id: projectId },
        include: WITH_ROLES,
      });
    });

    // After commit, so subscribers (ROLE_MATCHED fan-out) see PUBLISHED.
    const approvedPayload: ProjectApprovedPayload = {
      projectId: result.id,
      producerId: result.producerId,
    };
    await emitSettled(this.events, Events.ProjectApproved, approvedPayload);
    await this.notifier.projectApproved(await this.ownerUserId(result), result);
    return toProjectView(result, "ADMIN");
  }

  private async assertProducerVerified(
    producerId: string,
    now: Date,
  ): Promise<void> {
    const { state } = await this.producerVerification.summaryForProducer(
      producerId,
      now,
    );
    if (state === "APPROVED") return;
    throw new ProducerVerificationRequiredError(
      "Producer verification required",
      `This project has never been live, and its producer's business verification is ${state}. It can be approved once the producer's documents are approved.`,
      { state },
    );
  }

  async reject(
    projectId: string,
    adminUserId: string,
    input: RejectProjectInput,
  ): Promise<ProjectView> {
    await this.expectPendingReview(projectId);
    const { count } = await this.prisma.project.updateMany({
      where: { id: projectId, status: "PENDING_REVIEW", deletedAt: null },
      data: {
        status: "REJECTED",
        moderatedAt: new Date(),
        moderatedBy: adminUserId,
        rejectionReason: input.reason,
      },
    });
    if (count === 0) throw notPending();

    const updated = await this.prisma.project.findUniqueOrThrow({
      where: { id: projectId },
      include: WITH_ROLES,
    });
    await this.notifier.projectRejected(
      await this.ownerUserId(updated),
      updated,
      input.reason,
    );
    return toProjectView(updated, "ADMIN");
  }

  /** Fast-path read: 404 when gone, 409 when already decided. */
  private async expectPendingReview(
    projectId: string,
  ): Promise<ProjectWithRoles> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, deletedAt: null },
      include: WITH_ROLES,
    });
    if (!project) throw new NotFoundError("Project not found");
    if (project.status !== "PENDING_REVIEW") throw notPending(project.status);
    return project;
  }

  private async ownerUserId(project: { producerId: string }): Promise<string> {
    const producer = await this.prisma.producerProfile.findUniqueOrThrow({
      where: { id: project.producerId },
      select: { userId: true },
    });
    return producer.userId;
  }
}

function notPending(status?: string): ProjectInvalidTransitionError {
  return new ProjectInvalidTransitionError(
    status
      ? `Project is ${status.toLowerCase()}, not pending review`
      : "Project was already decided",
  );
}

function toListItem(row: ProjectWithRoles): AdminProjectListItem {
  return {
    ...toProjectView(row, "ADMIN"),
    edited: row.status === "PENDING_REVIEW" && row.approvedSnapshot !== null,
    hiddenAt: row.hiddenAt?.toISOString() ?? null,
    hiddenReason: row.hiddenReason,
    hiddenBy: row.hiddenBy,
  };
}
