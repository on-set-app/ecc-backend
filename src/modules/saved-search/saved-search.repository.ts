import { Injectable } from "@nestjs/common";
import type { Prisma, SavedSearch, SavedSearchFrequency } from "@prisma/client";

import { PrismaService } from "../../infra/prisma/prisma.service";

import type { SweptFrequency } from "./saved-search.constants";

/** What the sweep needs about one due search and its owner. */
export type DueSavedSearch = Pick<
  SavedSearch,
  "id" | "name" | "filters" | "lastAlertedAt" | "createdAt"
> & {
  talent: {
    userId: string;
    isMinor: boolean;
    dob: Date | null;
    blockedProducers: string[];
    deletedAt: Date | null;
    user: { deletedAt: Date | null; suspendedAt: Date | null };
  };
};

export interface CreateSavedSearchData {
  readonly name: string;
  readonly filters: Prisma.InputJsonValue;
  readonly frequency: SavedSearchFrequency;
}

/** Row-level lock on the owner, so two parallel creates cannot both pass the cap. */
async function lockTalentRow(
  tx: Prisma.TransactionClient,
  talentId: string,
): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "TalentProfile" WHERE "id" = ${talentId} FOR UPDATE`;
}

@Injectable()
export class SavedSearchRepository {
  constructor(private readonly prisma: PrismaService) {}

  // ===========================================================================
  // The talent's own searches
  // ===========================================================================

  listForTalent(talentId: string): Promise<SavedSearch[]> {
    return this.prisma.savedSearch.findMany({
      where: { talentId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
  }

  findOwned(id: string, talentId: string): Promise<SavedSearch | null> {
    return this.prisma.savedSearch.findFirst({ where: { id, talentId } });
  }

  /**
   * Insert unless the talent already has `max`. Count and insert run in one
   * transaction behind a lock on the talent row; null means the cap was hit.
   */
  createCapped(
    talentId: string,
    data: CreateSavedSearchData,
    max: number,
  ): Promise<SavedSearch | null> {
    return this.prisma.$transaction(async (tx) => {
      await lockTalentRow(tx, talentId);
      const count = await tx.savedSearch.count({ where: { talentId } });
      if (count >= max) return null;
      return tx.savedSearch.create({ data: { talentId, ...data } });
    });
  }

  /** Null when the row is not this talent's (or is gone). */
  async updateOwned(
    id: string,
    talentId: string,
    data: Prisma.SavedSearchUpdateManyMutationInput,
  ): Promise<SavedSearch | null> {
    const { count } = await this.prisma.savedSearch.updateMany({
      where: { id, talentId },
      data,
    });
    return count === 0 ? null : this.findOwned(id, talentId);
  }

  async deleteOwned(id: string, talentId: string): Promise<boolean> {
    const { count } = await this.prisma.savedSearch.deleteMany({
      where: { id, talentId },
    });
    return count > 0;
  }

  // ===========================================================================
  // Sweep
  // ===========================================================================
  // "Due" = this frequency, and the cursor — max(lastAlertedAt, createdAt),
  // which is lastAlertedAt once set (it is never set before createdAt) — is
  // at or before `dueBefore`.

  private dueWhere(
    frequency: SweptFrequency,
    dueBefore: Date,
  ): Prisma.SavedSearchWhereInput {
    return {
      frequency,
      OR: [
        { lastAlertedAt: { lte: dueBefore } },
        { lastAlertedAt: null, createdAt: { lte: dueBefore } },
      ],
    };
  }

  /** The oldest cursor among due searches, or null when none is due. */
  async oldestDueCursor(
    frequency: SweptFrequency,
    dueBefore: Date,
  ): Promise<Date | null> {
    const [alerted, never] = await Promise.all([
      this.prisma.savedSearch.aggregate({
        where: { frequency, lastAlertedAt: { lte: dueBefore } },
        _min: { lastAlertedAt: true },
      }),
      this.prisma.savedSearch.aggregate({
        where: {
          frequency,
          lastAlertedAt: null,
          createdAt: { lte: dueBefore },
        },
        _min: { createdAt: true },
      }),
    ]);
    const candidates = [alerted._min.lastAlertedAt, never._min.createdAt]
      .filter((d): d is Date => d !== null)
      .map((d) => d.getTime());
    return candidates.length > 0 ? new Date(Math.min(...candidates)) : null;
  }

  /** One batch of due searches, oldest cursor first. */
  findDue(
    frequency: SweptFrequency,
    dueBefore: Date,
    limit: number,
  ): Promise<DueSavedSearch[]> {
    return this.prisma.savedSearch.findMany({
      where: this.dueWhere(frequency, dueBefore),
      orderBy: [
        { lastAlertedAt: { sort: "asc", nulls: "first" } },
        { createdAt: "asc" },
        { id: "asc" },
      ],
      take: limit,
      select: {
        id: true,
        name: true,
        filters: true,
        lastAlertedAt: true,
        createdAt: true,
        talent: {
          select: {
            userId: true,
            isMinor: true,
            dob: true,
            blockedProducers: true,
            deletedAt: true,
            user: { select: { deletedAt: true, suspendedAt: true } },
          },
        },
      },
    });
  }

  /**
   * Claim one search's window: advance the cursor to `cutoff` and add the
   * matches, only if the row still holds the cursor (and frequency) this
   * sweep read. False means another run, or the talent, got there first — and
   * then this run must not notify. Called BEFORE the notification is sent: a
   * missed alert is the failure we accept, a duplicate is the one we don't.
   */
  async claimWindow(
    id: string,
    frequency: SweptFrequency,
    previousCursor: Date | null,
    cutoff: Date,
    matches: number,
  ): Promise<boolean> {
    const { count } = await this.prisma.savedSearch.updateMany({
      where: { id, frequency, lastAlertedAt: previousCursor },
      data: {
        lastAlertedAt: cutoff,
        ...(matches > 0 ? { newMatchCount: { increment: matches } } : {}),
      },
    });
    return count === 1;
  }

  /**
   * The early exit's bookkeeping: no role went live for anyone, so every due
   * search moves its cursor to `cutoff` in one statement.
   */
  async advanceAllDue(
    frequency: SweptFrequency,
    dueBefore: Date,
    cutoff: Date,
  ): Promise<number> {
    const { count } = await this.prisma.savedSearch.updateMany({
      where: this.dueWhere(frequency, dueBefore),
      data: { lastAlertedAt: cutoff },
    });
    return count;
  }
}
