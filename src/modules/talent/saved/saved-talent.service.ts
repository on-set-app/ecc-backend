import { Injectable } from "@nestjs/common";
import type { ProducerProfile } from "@prisma/client";

import {
  SAVED_TALENT_MAX,
  type SavedTalentList,
  type SavedTalentListQuery,
  type SaveTalentResult,
  type UnsaveTalentResult,
} from "@shared";

import {
  NotFoundError,
  ValidationError,
} from "../../../common/errors/app-error";
import { decodeCursor, encodeCursor } from "../../../common/pagination/cursor";
import { ProducerRepository } from "../../producer/producer.repository";
import { TalentService } from "../talent.service";

import { SavedTalentLimitError } from "./saved-talent.errors";
import { toSavedTalentRow } from "./saved-talent.mapper";
import {
  SavedTalentRepository,
  type SavedTalentKey,
} from "./saved-talent.repository";

// =============================================================================
// SavedTalentService — a producer's private bookmarks (talent profile phase,
// B5). Scoped to the calling producer throughout.
// -----------------------------------------------------------------------------
//   - save: only a profile the producer could open right now, with the exact
//     error GET /v1/public/talents/:id would give them; idempotent; capped at
//     SAVED_TALENT_MAX rows (every row counts, shown or not).
//   - unsave: always succeeds, even for a talent who has since blocked the
//     producer, been hidden or been deleted.
//   - list: the same "could open it" rule, in SQL. A row left out stays saved
//     and comes back when the producer can open the profile again.
// The talent is never told: nothing here emits an event or a notification.
// =============================================================================

@Injectable()
export class SavedTalentService {
  constructor(
    private readonly repo: SavedTalentRepository,
    private readonly producers: ProducerRepository,
    private readonly talents: TalentService,
  ) {}

  async save(userId: string, talentId: string): Promise<SaveTalentResult> {
    const producer = await this.producerOf(userId);
    // The profile read's own gate: same checks, same order, same errors.
    await this.talents.assertProducerMayViewById(talentId, userId);
    const row = await this.repo.saveCapped(
      producer.id,
      talentId,
      SAVED_TALENT_MAX,
    );
    if (!row) {
      throw new SavedTalentLimitError(
        "Saved talent limit reached",
        `You can keep up to ${SAVED_TALENT_MAX} saved talent. Unsave one to save another.`,
        { max: SAVED_TALENT_MAX },
      );
    }
    return { saved: true, savedAt: row.createdAt.toISOString() };
  }

  async unsave(userId: string, talentId: string): Promise<UnsaveTalentResult> {
    const producer = await this.producerOf(userId);
    await this.repo.unsave(producer.id, talentId);
    return { saved: false };
  }

  async list(
    userId: string,
    query: SavedTalentListQuery,
  ): Promise<SavedTalentList> {
    const producer = await this.producerOf(userId);
    const rows = await this.repo.listOpenable(
      { id: producer.id, canSearchTalent: producer.canSearchTalent },
      query.limit,
      keyOf(query.cursor),
    );
    const page = rows.slice(0, query.limit);
    const last = page[page.length - 1];
    return {
      items: page.map(toSavedTalentRow),
      nextCursor:
        rows.length > query.limit && last
          ? encodeCursor({
              id: last.id,
              sortValue: last.createdAt.toISOString(),
            })
          : null,
    };
  }

  /** The producer endpoints' usual 404 before the profile exists. */
  private async producerOf(userId: string): Promise<ProducerProfile> {
    const producer = await this.producers.findByUserId(userId);
    if (!producer) throw new NotFoundError("Producer profile not found");
    return producer;
  }
}

/** The list cursor carries the last row's (createdAt, id). */
function keyOf(cursor: string | undefined): SavedTalentKey | undefined {
  const decoded = decodeCursor(cursor);
  if (!decoded) return undefined;
  const createdAt =
    typeof decoded.sortValue === "string" ? new Date(decoded.sortValue) : null;
  if (!createdAt || Number.isNaN(createdAt.getTime())) {
    throw new ValidationError("Invalid pagination cursor");
  }
  return { createdAt, id: decoded.id };
}
