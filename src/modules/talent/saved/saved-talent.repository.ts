import { Injectable } from "@nestjs/common";
import { Prisma, type SavedTalent } from "@prisma/client";

import { isUniqueViolation } from "../../../common/errors/prisma-errors";
import { PrismaService } from "../../../infra/prisma/prisma.service";
import type { TalentWithMedia } from "../talent.mapper";
import {
  openableByProducer,
  TALENT_SEARCH_ROW_INCLUDE,
  type OpeningProducer,
} from "../talent.repository";

/** Where a page of the list starts: the last row of the page before. */
export interface SavedTalentKey {
  readonly createdAt: Date;
  readonly id: string;
}

/** One saved row with the talent columns a search row maps. */
export interface SavedTalentListRow {
  readonly id: string;
  readonly createdAt: Date;
  readonly talent: TalentWithMedia;
}

/**
 * Serialises one producer's saves, so the cap count and the insert agree.
 * FOR NO KEY UPDATE, not FOR UPDATE: the foreign-key checks of rows that
 * point at the producer (projects, bookings, threads) take FOR KEY SHARE on
 * it, which FOR UPDATE would block (the talent block's lock, same reason).
 */
async function lockProducer(
  tx: Prisma.TransactionClient,
  producerId: string,
): Promise<void> {
  await tx.$queryRaw(
    Prisma.sql`SELECT "id" FROM "ProducerProfile" WHERE "id" = ${producerId} FOR NO KEY UPDATE`,
  );
}

@Injectable()
export class SavedTalentRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Idempotent save under the cap. An existing save comes back unchanged
   * (its createdAt is the savedAt), whatever the count. Otherwise the count
   * and the insert run in one transaction behind the producer lock; null
   * means the cap was hit. The count uses the list's filter, so saves the
   * list leaves out do not count.
   */
  async saveCapped(
    producer: OpeningProducer,
    talentId: string,
    max: number,
  ): Promise<SavedTalent | null> {
    const producerId = producer.id;
    const pair = { producerId_talentId: { producerId, talentId } };
    try {
      return await this.prisma.$transaction(async (tx) => {
        await lockProducer(tx, producerId);
        const existing = await tx.savedTalent.findUnique({ where: pair });
        if (existing) return existing;
        const count = await tx.savedTalent.count({
          where: { producerId, talent: openableByProducer(producer) },
        });
        if (count >= max) return null;
        return tx.savedTalent.create({ data: { producerId, talentId } });
      });
    } catch (err) {
      // The lock already serialises one producer's saves; the unique pair is
      // the backstop. A save that loses to it is a save that already exists.
      if (!isUniqueViolation(err)) throw err;
      const existing = await this.prisma.savedTalent.findUnique({
        where: pair,
      });
      if (!existing) throw err;
      return existing;
    }
  }

  /** Idempotent: removing a save that is not there is a no-op. */
  async unsave(producerId: string, talentId: string): Promise<void> {
    await this.prisma.savedTalent.deleteMany({
      where: { producerId, talentId },
    });
  }

  /**
   * The producer's saves whose profile they can open right now, newest
   * first, `limit + 1` rows so the caller can tell whether more follow. The
   * visibility rule is in the query, so a page is never short because of a
   * row left out. Keyset on (createdAt, id), not Prisma's cursor/skip: a
   * cursor row unsaved or hidden between pages would break that.
   */
  listOpenable(
    producer: OpeningProducer,
    limit: number,
    after?: SavedTalentKey,
  ): Promise<SavedTalentListRow[]> {
    return this.prisma.savedTalent.findMany({
      where: {
        producerId: producer.id,
        talent: openableByProducer(producer),
        ...(after && {
          OR: [
            { createdAt: { lt: after.createdAt } },
            { createdAt: after.createdAt, id: { lt: after.id } },
          ],
        }),
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
      select: {
        id: true,
        createdAt: true,
        talent: { include: TALENT_SEARCH_ROW_INCLUDE },
      },
    });
  }
}
