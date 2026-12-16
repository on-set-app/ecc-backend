import { Injectable } from "@nestjs/common";
import type { Prisma, ProducerAccountGroup } from "@prisma/client";

import type { ProducerAccountTypeUsageResponse } from "@shared";

import { PrismaService } from "../../../infra/prisma/prisma.service";
import { PRODUCER_ACCOUNT_TYPE_META_ID } from "../../producer-account-type/producer-account-type.repository";

// =============================================================================
// Write side of the producer account types: the revision-bumping transaction
// and the set-based SQL the admin service needs (reorder, usage counts).
// =============================================================================

export type AccountTypeTx = Prisma.TransactionClient;

interface UsageRow {
  id: string;
  producers: number;
}

@Injectable()
export class ProducerAccountTypeWriteRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Runs `fn` in one transaction that first bumps the revision. Bumping first
   * takes the meta row lock, so concurrent writes run one after another and
   * each sees what the previous one committed — the duplicate and stale-order
   * checks cannot race. A failed check rolls the bump back with the rest.
   */
  write<T>(fn: (tx: AccountTypeTx) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await tx.producerAccountTypeMeta.upsert({
        where: { id: PRODUCER_ACCOUNT_TYPE_META_ID },
        create: { id: PRODUCER_ACCOUNT_TYPE_META_ID, revision: 1 },
        update: { revision: { increment: 1 } },
      });
      return fn(tx);
    });
  }

  async nextPosition(
    tx: AccountTypeTx,
    group: ProducerAccountGroup,
  ): Promise<number> {
    const max = await tx.producerAccountType.aggregate({
      where: { group },
      _max: { position: true },
    });
    return (max._max.position ?? -1) + 1;
  }

  /** position = index in `ids`, one statement. */
  async applyOrder(tx: AccountTypeTx, ids: readonly string[]): Promise<void> {
    const ordered = [...ids];
    await tx.$executeRaw`
      UPDATE "ProducerAccountType" AS t
      SET "position" = o.ord - 1, "updatedAt" = CURRENT_TIMESTAMP
      FROM unnest(${ordered}::text[]) WITH ORDINALITY AS o(id, ord)
      WHERE t.id = o.id`;
  }

  /** Live producer profiles per type id; unused types are left out. */
  async usage(): Promise<ProducerAccountTypeUsageResponse> {
    const rows = await this.prisma.$queryRaw<UsageRow[]>`
      SELECT t.id, COUNT(p.id)::int AS producers
      FROM "ProducerAccountType" t
      JOIN "ProducerProfile" p
        ON p."accountTypeKey" = t.key AND p."deletedAt" IS NULL
      GROUP BY t.id`;
    const byTypeId: ProducerAccountTypeUsageResponse["byTypeId"] = {};
    for (const row of rows) byTypeId[row.id] = { producers: row.producers };
    return { byTypeId };
  }
}
