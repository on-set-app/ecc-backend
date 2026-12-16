import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

import type {
  AdminTalentBlockList,
  AdminTalentBlockListQuery,
  AdminTalentBlockRow,
} from "@shared";

import { PrismaService } from "../../../infra/prisma/prisma.service";

import { storedCascade } from "./block-outcome";

const BLOCK_ROW_INCLUDE = {
  talent: { select: { id: true, userId: true, displayName: true } },
  producer: { select: { id: true, userId: true, companyName: true } },
} satisfies Prisma.TalentProducerBlockInclude;

type BlockRowWithParties = Prisma.TalentProducerBlockGetPayload<{
  include: typeof BLOCK_ROW_INCLUDE;
}>;

/**
 * Round 4 set 3: the reasons talents gave for blocking producers, for
 * moderation. Read only; newest block first; filter by producer, talent or
 * reason. Only admins reach it — the producer never sees a block reason.
 * Set 3 follow-up: each row also says what the block did and which report
 * it filed or matched (block-outcome.ts).
 */
@Injectable()
export class TalentBlockAdminService {
  constructor(private readonly prisma: PrismaService) {}

  async list(query: AdminTalentBlockListQuery): Promise<AdminTalentBlockList> {
    const where: Prisma.TalentProducerBlockWhereInput = {
      ...(query.producerId !== undefined && { producerId: query.producerId }),
      ...(query.talentId !== undefined && { talentId: query.talentId }),
      ...(query.reason !== undefined && { reason: query.reason }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.talentProducerBlock.findMany({
        where,
        orderBy: [
          { createdAt: "desc" },
          { talentId: "asc" },
          { producerId: "asc" },
        ],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        include: BLOCK_ROW_INCLUDE,
      }),
      this.prisma.talentProducerBlock.count({ where }),
    ]);
    return {
      items: rows.map(toAdminTalentBlockRow),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }
}

export function toAdminTalentBlockRow(
  row: BlockRowWithParties,
): AdminTalentBlockRow {
  return {
    talent: {
      id: row.talent.id,
      userId: row.talent.userId,
      displayName: row.talent.displayName,
    },
    producer: {
      id: row.producer.id,
      userId: row.producer.userId,
      companyName: row.producer.companyName,
    },
    reason: row.reason ?? null,
    note: row.note ?? null,
    cascade: storedCascade(row),
    reportId: row.reportId ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
