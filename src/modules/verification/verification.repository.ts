import { Injectable } from "@nestjs/common";
import type { Prisma, Verification } from "@prisma/client";

import { PrismaService } from "../../infra/prisma/prisma.service";

import {
  VERIFICATION_APPLICANT_INCLUDE,
  type VerificationWithApplicant,
} from "./verification.mapper";

@Injectable()
export class VerificationRepository {
  constructor(private readonly prisma: PrismaService) {}

  create(
    data: Prisma.VerificationCreateInput,
    tx: Prisma.TransactionClient = this.prisma,
  ): Promise<Verification> {
    return tx.verification.create({ data });
  }

  findById(id: string): Promise<Verification | null> {
    return this.prisma.verification.findUnique({ where: { id } });
  }

  /** Latest-first list of all verifications for a single user. */
  listForUser(userId: string): Promise<Verification[]> {
    return this.prisma.verification.findMany({
      where: { userId },
      include: { diditSession: true },
      orderBy: { createdAt: "desc" },
    });
  }

  /** Has the user already filed a verification that's still being reviewed? */
  findPendingForUser(
    userId: string,
    tx: Prisma.TransactionClient = this.prisma,
    kinds?: readonly string[],
  ): Promise<Verification | null> {
    return tx.verification.findFirst({
      where: {
        userId,
        status: "PENDING",
        ...(kinds ? { kind: { in: [...kinds] } } : {}),
      },
    });
  }

  /**
   * Admin queue. Filter by status, with who filed it. Oldest first (QA
   * 2026-11-02): whoever has waited longest is reviewed first.
   */
  list(filter: {
    status?: Prisma.VerificationWhereInput["status"];
  }): Promise<VerificationWithApplicant[]> {
    return this.prisma.verification.findMany({
      where: filter.status ? { status: filter.status } : undefined,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      include: VERIFICATION_APPLICANT_INCLUDE,
    });
  }

  /** Reviewer identities for the "decided by" line. */
  async reviewers(
    userIds: readonly string[],
  ): Promise<
    Map<
      string,
      { userId: string; email: string | null; fullName: string | null }
    >
  > {
    if (userIds.length === 0) return new Map();
    const rows = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(userIds)] } },
      select: { id: true, email: true, fullName: true },
    });
    return new Map(
      rows.map((r) => [
        r.id,
        { userId: r.id, email: r.email, fullName: r.fullName },
      ]),
    );
  }

  /**
   * Status-guarded decision write: only a PENDING row moves, so of N
   * parallel decisions exactly one sees count 1.
   */
  async decide(
    id: string,
    data: Prisma.VerificationUpdateManyMutationInput,
    tx: Prisma.TransactionClient = this.prisma,
  ): Promise<boolean> {
    const { count } = await tx.verification.updateMany({
      where: { id, status: "PENDING" },
      data,
    });
    return count === 1;
  }

  update(
    id: string,
    data: Prisma.VerificationUpdateInput,
  ): Promise<Verification> {
    return this.prisma.verification.update({ where: { id }, data });
  }

  /**
   * Retention sweep input (ON-SET Phase 6): rows a reviewer has decided
   * that still hold a stored document.
   *
   * PENDING rows are excluded — deleting a document before it is reviewed
   * would destroy the evidence the reviewer is waiting to look at.
   */
  listDecidedWithDocuments(limit: number): Promise<Verification[]> {
    return this.prisma.verification.findMany({
      where: {
        status: { in: ["APPROVED", "REJECTED", "EXPIRED"] },
        documentDeletedAt: null,
        OR: [{ documentKey: { not: null } }, { backKey: { not: null } }],
      },
      // Oldest decision first, so a backlog drains in the order the
      // documents became deletable rather than leaving the earliest
      // reviewed ones sitting longest.
      orderBy: { reviewedAt: "asc" },
      take: limit,
    });
  }
}
