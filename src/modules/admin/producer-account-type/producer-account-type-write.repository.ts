import { Injectable } from "@nestjs/common";
import type { Prisma, ProducerAccountGroup } from "@prisma/client";

import type { ProducerAccountTypeUsageResponse } from "@shared";

import { PrismaService } from "../../../infra/prisma/prisma.service";
import { accountTypeKeyOf } from "../../producer/producer-account.rules";
import { PRODUCER_ACCOUNT_TYPE_META_ID } from "../../producer-account-type/producer-account-type.repository";

// =============================================================================
// Write side of the producer account types: the revision-bumping transaction
// and the set-based queries the admin service needs (reorder, usage counts).
// =============================================================================

export type AccountTypeTx = Prisma.TransactionClient;

/** What a write produced, and whether it changed anything stored. */
export interface AccountTypeWrite<T> {
  readonly value: T;
  readonly changed: boolean;
}

@Injectable()
export class ProducerAccountTypeWriteRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Runs `fn` in one transaction that first locks the revision row, so
   * concurrent writes run one after another and each sees what the previous
   * one committed — the duplicate and stale-order checks cannot race. The
   * revision moves only when `fn` reports a change: a no-op keeps every
   * client's cached list valid. A failed check rolls everything back. (The
   * migration seeds the row; without it the lock is skipped and the bump
   * creates it.)
   */
  write<T>(
    fn: (tx: AccountTypeTx) => Promise<AccountTypeWrite<T>>,
  ): Promise<AccountTypeWrite<T>> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "id" FROM "ProducerAccountTypeMeta"
        WHERE "id" = ${PRODUCER_ACCOUNT_TYPE_META_ID}
        FOR UPDATE`;
      const outcome = await fn(tx);
      if (outcome.changed) {
        await tx.producerAccountTypeMeta.upsert({
          where: { id: PRODUCER_ACCOUNT_TYPE_META_ID },
          create: { id: PRODUCER_ACCOUNT_TYPE_META_ID, revision: 1 },
          update: { revision: { increment: 1 } },
        });
      }
      return outcome;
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

  /**
   * Live producer profiles per type id; unused types are left out. Counted
   * by the type the API reads for each profile (accountTypeKeyOf), not the
   * stored key: an older revision still serving during a rollout writes
   * profiles without a group or type, or moves companyType without them,
   * and those rows only take their derived values when next saved. Grouping
   * by the four deciding columns first keeps the rows read to a handful,
   * however many producers there are.
   */
  async usage(): Promise<ProducerAccountTypeUsageResponse> {
    const [types, groups] = await Promise.all([
      this.prisma.producerAccountType.findMany({
        select: { id: true, key: true },
      }),
      this.prisma.producerProfile.groupBy({
        by: ["accountGroup", "accountTypeKey", "companyType", "entityType"],
        where: { deletedAt: null },
        _count: { _all: true },
      }),
    ]);
    const idByKey = new Map(types.map((type) => [type.key, type.id]));
    const byTypeId: ProducerAccountTypeUsageResponse["byTypeId"] = {};
    for (const row of groups) {
      const id = idByKey.get(accountTypeKeyOf(row));
      if (!id) continue;
      byTypeId[id] = {
        producers: (byTypeId[id]?.producers ?? 0) + row._count._all,
      };
    }
    return { byTypeId };
  }
}
