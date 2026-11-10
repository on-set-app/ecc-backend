import { Injectable, Logger } from "@nestjs/common";
import type { Prisma, SavedSearch } from "@prisma/client";

import {
  SAVED_SEARCHES_MAX_PER_TALENT,
  SavedSearchFilters,
  SavedSearchFrequencies,
  type CreateSavedSearchInput,
  type SavedSearchListResult,
  type SavedSearchView,
  type UpdateSavedSearchInput,
} from "@shared";

import { NotFoundError } from "../../common/errors/app-error";
import { TalentRepository } from "../talent/talent.repository";

import { SavedSearchLimitError } from "./saved-search.errors";
import { SavedSearchRepository } from "./saved-search.repository";

// =============================================================================
// SavedSearchService — the talent's own saved searches (ON-SET 2, T-04/T-05).
// -----------------------------------------------------------------------------
// Scoped to `me` throughout. A search that is not the caller's answers 404,
// the same as one that does not exist, so ids cannot be probed.
//
// The alert sweep lives in SavedSearchAlertService; this file only reads and
// writes the rows.
// =============================================================================

const SEARCH_NOT_FOUND = "Saved search not found";

@Injectable()
export class SavedSearchService {
  private readonly logger = new Logger(SavedSearchService.name);

  constructor(
    private readonly repo: SavedSearchRepository,
    private readonly talents: TalentRepository,
  ) {}

  async list(userId: string): Promise<SavedSearchListResult> {
    const talentId = await this.talentIdOf(userId);
    const rows = await this.repo.listForTalent(talentId);
    return { items: rows.map((row) => this.toView(row)) };
  }

  async create(
    userId: string,
    input: CreateSavedSearchInput,
  ): Promise<SavedSearchView> {
    const talentId = await this.talentIdOf(userId);
    const created = await this.repo.createCapped(
      talentId,
      {
        name: input.name,
        // Already parsed by SavedSearchFilters at the boundary: only the
        // feed's own facets, canonical values, nothing else.
        filters: input.filters as Prisma.InputJsonValue,
        frequency: input.frequency,
      },
      SAVED_SEARCHES_MAX_PER_TALENT,
    );
    if (!created) {
      throw new SavedSearchLimitError(
        "Saved search limit reached",
        `You can keep up to ${SAVED_SEARCHES_MAX_PER_TALENT} saved searches. Delete one to save another.`,
        { max: SAVED_SEARCHES_MAX_PER_TALENT },
      );
    }
    return this.toView(created);
  }

  async update(
    userId: string,
    id: string,
    input: UpdateSavedSearchInput,
  ): Promise<SavedSearchView> {
    const talentId = await this.talentIdOf(userId);
    const current = await this.repo.findOwned(id, talentId);
    if (!current) throw new NotFoundError(SEARCH_NOT_FOUND);
    const data: Prisma.SavedSearchUpdateManyMutationInput = {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.frequency !== undefined ? { frequency: input.frequency } : {}),
      // Turning alerts back on starts the window now. Otherwise the first
      // sweep would report every role that went live while they were off —
      // a burst about old roles, the opposite of what "on" was asked for.
      ...(current.frequency === SavedSearchFrequencies.Off &&
      input.frequency !== undefined &&
      input.frequency !== SavedSearchFrequencies.Off
        ? { lastAlertedAt: new Date() }
        : {}),
    };
    const updated = await this.repo.updateOwned(id, talentId, data);
    if (!updated) throw new NotFoundError(SEARCH_NOT_FOUND);
    return this.toView(updated);
  }

  async remove(userId: string, id: string): Promise<void> {
    const talentId = await this.talentIdOf(userId);
    const deleted = await this.repo.deleteOwned(id, talentId);
    if (!deleted) throw new NotFoundError(SEARCH_NOT_FOUND);
  }

  /** The talent opened the search: its "3 new" badge clears. */
  async markSeen(userId: string, id: string): Promise<SavedSearchView> {
    const talentId = await this.talentIdOf(userId);
    const updated = await this.repo.updateOwned(id, talentId, {
      newMatchCount: 0,
    });
    if (!updated) throw new NotFoundError(SEARCH_NOT_FOUND);
    return this.toView(updated);
  }

  private async talentIdOf(userId: string): Promise<string> {
    const talent = await this.talents.findByUserId(userId);
    if (!talent) throw new NotFoundError("Talent profile not found");
    return talent.id;
  }

  private toView(row: SavedSearch): SavedSearchView {
    return {
      id: row.id,
      name: row.name,
      filters: this.readFilters(row),
      frequency: row.frequency,
      newMatchCount: row.newMatchCount,
      lastAlertedAt: row.lastAlertedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  /**
   * Re-validated on read: the column is JSON, and a value that no longer
   * parses (a facet value retired from the taxonomy) must not reach the app
   * as if it were a query. It reads as "no filters" and is logged.
   */
  private readFilters(row: SavedSearch): SavedSearchFilters {
    const parsed = SavedSearchFilters.safeParse(row.filters);
    if (parsed.success) return parsed.data;
    this.logger.warn(
      `Saved search ${row.id} holds filters that no longer parse`,
    );
    return {};
  }
}
