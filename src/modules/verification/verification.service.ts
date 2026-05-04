import { Injectable } from '@nestjs/common';
import type { Verification, VerificationStatus as PrismaStatus } from '@prisma/client';

import type {
  CreateVerificationInput,
  RejectVerificationInput,
  VerificationStatus,
  VerificationView,
} from '@shared';

import { NotFoundError } from '../../common/errors/app-error';
import {
  VerificationNotPendingError,
  VerificationPendingExistsError,
} from '../../common/errors/domain-errors';
import { PrismaService } from '../../infra/prisma/prisma.service';

import { toVerificationView } from './verification.mapper';
import { VerificationRepository } from './verification.repository';

@Injectable()
export class VerificationService {
  constructor(
    private readonly repo: VerificationRepository,
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Producer-side: submit a new verification request. Rejects if the user
   * already has one in PENDING — they should wait for the admin to act,
   * not pile up requests.
   */
  async create(userId: string, input: CreateVerificationInput): Promise<VerificationView> {
    const existing = await this.repo.findPendingForUser(userId);
    if (existing) {
      throw new VerificationPendingExistsError(
        'A verification request is already pending review',
      );
    }
    const created = await this.repo.create({
      user: { connect: { id: userId } },
      kind: input.kind,
      documentUrl: input.documentUrl,
      note: input.note ?? null,
    });
    return toVerificationView(created);
  }

  /** Producer-side: read all my verification requests, latest-first. */
  async listForUser(userId: string): Promise<VerificationView[]> {
    const rows = await this.repo.listForUser(userId);
    return rows.map(toVerificationView);
  }

  /** Admin-only: list pending requests (or any other status). */
  async listForAdmin(filter: { status?: VerificationStatus }): Promise<VerificationView[]> {
    const rows = await this.repo.list({ status: filter.status as PrismaStatus | undefined });
    return rows.map(toVerificationView);
  }

  /**
   * Admin-only: approve a pending verification. Side effect: flips the
   * producer's `verified` flag to true (if the user has a producer
   * profile). Wrapped in a transaction so the verification + flag flip
   * land atomically.
   */
  async approve(verificationId: string, adminUserId: string): Promise<VerificationView> {
    const v = await this.expectPending(verificationId);
    const updated = await this.prisma.$transaction(async (tx) => {
      const next = await tx.verification.update({
        where: { id: verificationId },
        data: {
          status: 'APPROVED',
          reviewedAt: new Date(),
          reviewedBy: adminUserId,
          rejectionReason: null,
        },
      });
      // Best-effort: if the user has a producer profile, mark it verified.
      // (User might be a talent applying for a different verification kind
      // in the future; for now, only producer flag exists.)
      await tx.producerProfile
        .updateMany({
          where: { userId: v.userId, deletedAt: null },
          data: { verified: true },
        })
        .catch(() => {
          /* no producer profile — fine, the verification stands on its own */
        });
      return next;
    });
    return toVerificationView(updated);
  }

  /**
   * Admin-only: reject a pending verification with a reason. Producer sees
   * the reason on their next /verifications/me read.
   */
  async reject(
    verificationId: string,
    adminUserId: string,
    input: RejectVerificationInput,
  ): Promise<VerificationView> {
    await this.expectPending(verificationId);
    const updated = await this.repo.update(verificationId, {
      status: 'REJECTED',
      reviewedAt: new Date(),
      reviewedBy: adminUserId,
      rejectionReason: input.reason,
    });
    return toVerificationView(updated);
  }

  private async expectPending(id: string): Promise<Verification> {
    const v = await this.repo.findById(id);
    if (!v) throw new NotFoundError('Verification not found');
    if (v.status !== 'PENDING') {
      throw new VerificationNotPendingError(
        `Verification already ${v.status.toLowerCase()}`,
      );
    }
    return v;
  }
}
