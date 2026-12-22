import { Injectable } from "@nestjs/common";
import type {
  Prisma,
  SupportRequest,
  SupportRequestStatus,
} from "@prisma/client";

import {
  lockAccountScope,
  storedRateLimited,
  storedRateLookback,
  storedRateRetryAfter,
  type StoredRateWindow,
} from "../../common/rate-limit/stored-rate-limit";
import { PrismaService } from "../../infra/prisma/prisma.service";

export interface SupportListFilter {
  readonly status?: SupportRequestStatus;
  readonly cursorId?: string;
  readonly limit: number;
}

const REQUESTER_SELECT = {
  id: true,
  role: true,
  email: true,
  fullName: true,
  talentProfile: { select: { displayName: true } },
  producerProfile: { select: { companyName: true } },
} satisfies Prisma.UserSelect;

const ADMIN_INCLUDE = {
  user: { select: REQUESTER_SELECT },
  resolver: { select: { id: true, email: true } },
} satisfies Prisma.SupportRequestInclude;

export type SupportRequestForAdmin = Prisma.SupportRequestGetPayload<{
  include: typeof ADMIN_INCLUDE;
}>;

@Injectable()
export class SupportRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Store a request unless the account is over a limit. Under the account's
   * advisory lock, its requests inside the longest window are read first, so
   * parallel submits are counted one after another; over a limit it throws
   * the 429 and stores nothing.
   */
  async createWithinLimits(
    data: {
      userId: string;
      subject: string;
      message: string;
      flagged: boolean;
    },
    limits: readonly StoredRateWindow[],
    now: Date = new Date(),
  ): Promise<SupportRequest> {
    const lookback = storedRateLookback(limits);
    return this.prisma.$transaction(async (tx) => {
      await lockAccountScope(tx, "support", data.userId);
      const recent = await tx.supportRequest.findMany({
        where: {
          userId: data.userId,
          createdAt: { gt: new Date(now.getTime() - lookback.windowMs) },
        },
        orderBy: { createdAt: "desc" },
        take: lookback.take,
        select: { createdAt: true },
      });
      const retryAfter = storedRateRetryAfter(
        recent.map((r) => r.createdAt),
        limits,
        now,
      );
      if (retryAfter !== null) throw storedRateLimited(retryAfter);
      return tx.supportRequest.create({ data });
    });
  }

  findForAdmin(id: string): Promise<SupportRequestForAdmin | null> {
    return this.prisma.supportRequest.findUnique({
      where: { id },
      include: ADMIN_INCLUDE,
    });
  }

  /** Oldest first (the order to work them in), keyset-paged on id. */
  listForAdmin(filter: SupportListFilter): Promise<SupportRequestForAdmin[]> {
    return this.prisma.supportRequest.findMany({
      where: filter.status ? { status: filter.status } : {},
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: filter.limit + 1,
      ...(filter.cursorId ? { cursor: { id: filter.cursorId }, skip: 1 } : {}),
      include: ADMIN_INCLUDE,
    });
  }

  /**
   * Resolve an OPEN request. A conditional write, so of parallel resolves
   * exactly one changes the row (true) and the rest see it already resolved
   * (false) and keep the first resolution.
   */
  async claimResolution(
    id: string,
    data: { resolvedBy: string; resolutionNote: string | null },
  ): Promise<boolean> {
    const { count } = await this.prisma.supportRequest.updateMany({
      where: { id, status: "OPEN" },
      data: { ...data, status: "RESOLVED", resolvedAt: new Date() },
    });
    return count === 1;
  }
}
