import { Injectable } from "@nestjs/common";
import type { Prisma, Verification } from "@prisma/client";

import { PrismaService } from "../../infra/prisma/prisma.service";

import type { VerificationWithApplicant } from "./verification.mapper";

@Injectable()
export class VerificationRepository {
  constructor(private readonly prisma: PrismaService) {}

  create(data: Prisma.VerificationCreateInput): Promise<Verification> {
    return this.prisma.verification.create({ data });
  }

  findById(id: string): Promise<Verification | null> {
    return this.prisma.verification.findUnique({ where: { id } });
  }

  /** Latest-first list of all verifications for a single user. */
  listForUser(userId: string): Promise<Verification[]> {
    return this.prisma.verification.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
    });
  }

  /** Has the user already filed a verification that's still being reviewed? */
  findPendingForUser(userId: string): Promise<Verification | null> {
    return this.prisma.verification.findFirst({
      where: { userId, status: "PENDING" },
    });
  }

  /** Admin queue. Filter by status, latest-first, with who filed it. */
  list(filter: {
    status?: Prisma.VerificationWhereInput["status"];
  }): Promise<VerificationWithApplicant[]> {
    return this.prisma.verification.findMany({
      where: filter.status ? { status: filter.status } : undefined,
      orderBy: { createdAt: "desc" },
      include: {
        user: { select: { id: true, role: true, fullName: true, phone: true } },
      },
    });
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
