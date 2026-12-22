import { Injectable } from "@nestjs/common";
import type { ProducerProfile } from "@prisma/client";
import { z } from "zod";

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
import { GuardianMinors } from "../../guardian/guardian-minors";
import { producerVerifiedNow } from "../../guardian/minor-reach";
import { ProducerRepository } from "../../producer/producer.repository";
import { isVerifiedProducer } from "../helpers/visibility";
import type { OpeningProducer } from "../talent.repository";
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
//     error GET /v1/public/talents/:id would give them (a producer without a
//     producer profile included); idempotent, even at the cap; capped at
//     SAVED_TALENT_MAX saves the list would show (rows it leaves out do not
//     count).
//   - unsave: always succeeds, even for a talent who has since blocked the
//     producer, been hidden or been deleted, and without a producer profile.
//   - list: the same "could open it" rule, in SQL. A row left out stays saved
//     and comes back when the producer can open the profile again. 404
//     without a producer profile, like the other /producers/me routes.
// The talent is never told: nothing here emits an event or a notification.
// =============================================================================

@Injectable()
export class SavedTalentService {
  constructor(
    private readonly repo: SavedTalentRepository,
    private readonly producers: ProducerRepository,
    private readonly talents: TalentService,
    // UX phase B7: which minors the producer may reach.
    private readonly guardianMinors: GuardianMinors,
  ) {}

  async save(userId: string, talentId: string): Promise<SaveTalentResult> {
    // The profile read's own gate first: same checks, same order, same
    // errors, also for a producer who has no producer profile yet (the gate
    // refuses them, so the lookup below finds one once it passes).
    await this.talents.assertProducerMayViewById(talentId, userId);
    const producer = await this.producerOf(userId);
    const row = await this.repo.saveCapped(
      this.opening(producer),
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
    // Without a producer profile nothing can be saved, so nothing to remove.
    const producer = await this.producers.findByUserId(userId);
    if (producer) await this.repo.unsave(producer.id, talentId);
    return { saved: false };
  }

  async list(
    userId: string,
    query: SavedTalentListQuery,
  ): Promise<SavedTalentList> {
    const producer = await this.producerOf(userId);
    const rows = await this.repo.listOpenable(
      this.opening(producer),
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

  /** The producer as the openable-profile filter reads it. */
  private opening(producer: ProducerProfile): OpeningProducer {
    return {
      id: producer.id,
      canSearchTalent: producer.canSearchTalent,
      // UX phase B3a: VERIFIED_PRODUCERS talent is listed for it.
      verified: isVerifiedProducer(producer),
      // UX phase B7: which minors it may reach.
      minors: {
        switchOn: this.guardianMinors.isOn(),
        verifiedProducer: producerVerifiedNow(producer),
      },
    };
  }

  /** The /producers/me routes' usual 404 before the profile exists. */
  private async producerOf(userId: string): Promise<ProducerProfile> {
    const producer = await this.producers.findByUserId(userId);
    if (!producer) throw new NotFoundError("Producer profile not found");
    return producer;
  }
}

/**
 * The cursor's sortValue as this list writes it: an ISO UTC datetime with a
 * four-digit year. Strict, because `new Date` also takes extended years
 * ("+200000-01-01…") that Postgres cannot compare against, which was a 500.
 */
const CursorTime = z.string().datetime();

/** The list cursor carries the last row's (createdAt, id). */
function keyOf(cursor: string | undefined): SavedTalentKey | undefined {
  const decoded = decodeCursor(cursor);
  if (!decoded) return undefined;
  const parsed = CursorTime.safeParse(decoded.sortValue);
  const createdAt = parsed.success ? new Date(parsed.data) : null;
  if (!createdAt || Number.isNaN(createdAt.getTime())) {
    throw new ValidationError("Invalid pagination cursor");
  }
  return { createdAt, id: decoded.id };
}
