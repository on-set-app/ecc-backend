import { Injectable } from "@nestjs/common";
import { Prisma, type ProducerAccountType } from "@prisma/client";

import { PrismaService } from "../../infra/prisma/prisma.service";

// =============================================================================
// Read side of the producer account types (round 4 set 3): the revision
// counter and every type. Writes live in admin/producer-account-type.
// =============================================================================

/** Id of the single ProducerAccountTypeMeta row. */
export const PRODUCER_ACCOUNT_TYPE_META_ID = 1;

/** Sibling order inside a group (rows are split by group in the mapper). */
export const PRODUCER_ACCOUNT_TYPE_ORDER = [
  { position: "asc" },
  { id: "asc" },
] as const satisfies Prisma.ProducerAccountTypeOrderByWithRelationInput[];

export interface ProducerAccountTypeSnapshotRows {
  revision: number;
  types: ProducerAccountType[];
}

@Injectable()
export class ProducerAccountTypeRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** One primary-key read. 0 only if the meta row is missing. */
  async readRevision(): Promise<number> {
    const meta = await this.prisma.producerAccountTypeMeta.findUnique({
      where: { id: PRODUCER_ACCOUNT_TYPE_META_ID },
      select: { revision: true },
    });
    return meta?.revision ?? 0;
  }

  /**
   * Revision and types read in one REPEATABLE READ snapshot, so the list is
   * exactly the one that revision names (admin writes bump it in the same
   * transaction as the change).
   */
  async readSnapshot(): Promise<ProducerAccountTypeSnapshotRows> {
    const [meta, types] = await this.prisma.$transaction(
      [
        this.prisma.producerAccountTypeMeta.findUnique({
          where: { id: PRODUCER_ACCOUNT_TYPE_META_ID },
          select: { revision: true },
        }),
        this.prisma.producerAccountType.findMany({
          orderBy: [...PRODUCER_ACCOUNT_TYPE_ORDER],
        }),
      ],
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    return { revision: meta?.revision ?? 0, types };
  }
}
