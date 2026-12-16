import { Inject, Injectable, Optional } from "@nestjs/common";
import type { ProjectStatus, VerificationStatus } from "@prisma/client";

import {
  PRODUCER_NEW_ACCOUNT_DAYS,
  type AdminProjectProducerView,
  type AdminProjectReReview,
  type AdminProjectReviewView,
} from "@shared";

import { NotFoundError } from "../../common/errors/app-error";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { toProducerAdminAccountFields } from "../producer/producer.mapper";
import { ProducerVerificationService } from "../verification/producer-verification.service";

import {
  diffAgainstSnapshot,
  parseApprovedSnapshot,
} from "./project-review-diff";
import { toProjectView, type ProjectWithRoles } from "./project.mapper";
import { ProjectRepository } from "./project.repository";
import { detectScamLanguage, type TextField } from "./review-signals";

const MS_PER_DAY = 86_400_000;

/** Injectable clock so account-age math is deterministic in tests. */
export const REVIEW_CLOCK = Symbol("REVIEW_CLOCK");
export type Clock = () => Date;

/**
 * Assembles everything a reviewer needs beside the approve/reject decision:
 * the project itself, who the producer is, and advisory scam signals. Read
 * only — decisions stay in ProjectService.approve/reject.
 */
@Injectable()
export class ProjectReviewService {
  private readonly now: Clock;

  constructor(
    private readonly repo: ProjectRepository,
    private readonly prisma: PrismaService,
    private readonly producerVerification: ProducerVerificationService,
    @Optional() @Inject(REVIEW_CLOCK) clock?: Clock,
  ) {
    this.now = clock ?? (() => new Date());
  }

  async getForAdminReview(projectId: string): Promise<AdminProjectReviewView> {
    const project = await this.repo.findById(projectId);
    if (!project) throw new NotFoundError("Project not found");

    const [
      producer,
      verificationStatus,
      verificationSummary,
      counts,
      moderator,
    ] = await Promise.all([
      this.loadProducer(project.producerId),
      this.latestVerificationStatus(project.producerId),
      // Round 4 set 2: the whole business verification. A project that was
      // never live can only be approved while this is APPROVED.
      this.producerVerification.summaryForProducer(
        project.producerId,
        this.now(),
      ),
      this.projectCounts(project.producerId),
      this.loadModerator(project.moderatedBy),
    ]);

    const producerView: AdminProjectProducerView = {
      ...producer,
      verificationStatus,
      verificationSummary,
      projectCounts: counts,
    };

    return {
      project: toProjectView(project, "ADMIN"),
      producer: producerView,
      signals: {
        flags: detectScamLanguage(textFieldsOf(project)),
        producerIsNew: producer.accountAgeDays < PRODUCER_NEW_ACCOUNT_DAYS,
        producerUnverified: !producer.verified,
        producerHasRejections: counts.rejected > 0,
      },
      review: reReviewOf(project),
      hidden: {
        hiddenAt: project.hiddenAt?.toISOString() ?? null,
        hiddenReason: project.hiddenReason,
        hiddenBy: project.hiddenBy,
      },
      moderator,
    };
  }

  private async loadModerator(
    userId: string | null,
  ): Promise<AdminProjectReviewView["moderator"]> {
    if (!userId) return null;
    const row = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true },
    });
    return { userId, email: row?.email ?? null };
  }

  private async loadProducer(
    producerId: string,
  ): Promise<
    Omit<
      AdminProjectProducerView,
      "verificationStatus" | "verificationSummary" | "projectCounts"
    >
  > {
    const row = await this.prisma.producerProfile.findUnique({
      where: { id: producerId },
      include: {
        user: { select: { phone: true, fullName: true, createdAt: true } },
      },
    });
    if (!row) throw new NotFoundError("Producer not found");
    const accountCreatedAt = row.user.createdAt;
    const accountAgeDays = Math.max(
      0,
      Math.floor(
        (this.now().getTime() - accountCreatedAt.getTime()) / MS_PER_DAY,
      ),
    );
    return {
      id: row.id,
      companyName: row.companyName,
      companyType: row.companyType,
      city: row.city,
      governorate: row.governorate,
      verified: row.verified,
      entityType: row.entityType,
      // Round 4 set 3: group, type, contact person, about, links.
      ...toProducerAdminAccountFields(row),
      fullName: row.user.fullName,
      phone: row.user.phone,
      accountCreatedAt: accountCreatedAt.toISOString(),
      accountAgeDays,
    };
  }

  private async latestVerificationStatus(
    producerId: string,
  ): Promise<VerificationStatus | null> {
    const latest = await this.prisma.verification.findFirst({
      where: { user: { producerProfile: { id: producerId } } },
      orderBy: { createdAt: "desc" },
      select: { status: true },
    });
    return latest?.status ?? null;
  }

  private async projectCounts(
    producerId: string,
  ): Promise<AdminProjectProducerView["projectCounts"]> {
    const rows = await this.prisma.project.groupBy({
      by: ["status"],
      where: { producerId, deletedAt: null },
      _count: { _all: true },
    });
    const byStatus = new Map<ProjectStatus, number>(
      rows.map((r) => [r.status, r._count._all] as const),
    );
    const total = rows.reduce((sum, r) => sum + r._count._all, 0);
    return {
      total,
      published: byStatus.get("PUBLISHED") ?? 0,
      rejected: byStatus.get("REJECTED") ?? 0,
      pendingReview: byStatus.get("PENDING_REVIEW") ?? 0,
    };
  }
}

/**
 * QA 2026-11-02: a project approved before and now back in review is an
 * edited re-review; the diff is against what the reviewer approved.
 */
function reReviewOf(project: ProjectWithRoles): AdminProjectReReview {
  const snapshot = parseApprovedSnapshot(project.approvedSnapshot);
  const edited = project.status === "PENDING_REVIEW" && snapshot !== null;
  return {
    edited,
    lastApprovedAt: snapshot?.approvedAt ?? null,
    changes: edited && snapshot ? diffAgainstSnapshot(snapshot, project) : [],
  };
}

function textFieldsOf(project: ProjectWithRoles): TextField[] {
  return [
    { field: "title", text: project.title },
    { field: "description", text: project.description },
    { field: "addressLine", text: project.addressLine },
    ...project.roles.flatMap((role, i) => [
      { field: `roles[${i}].title`, text: role.title },
      { field: `roles[${i}].description`, text: role.description },
    ]),
  ];
}
