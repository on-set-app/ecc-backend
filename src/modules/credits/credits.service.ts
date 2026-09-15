import { Injectable } from "@nestjs/common";

import type {
  CreditList,
  CreditListQuery,
  CreditView,
  ProductionView,
} from "@shared";

import { toCreditView, toProductionView } from "./credits.mapper";
import { CreditsRepository } from "./credits.repository";

// =============================================================================
// CreditsService — Phase 1 of the Credits/Productions refactor.
// -----------------------------------------------------------------------------
// Read-only orchestration over CreditsRepository. Two surfaces:
//
//   1. Embedded panels (top N, no pagination)
//      - getEmbeddedCreditsForTalent(id)  → top 5 + total count
//      - getEmbeddedProductionsForProducer(id) → top 5 + total count
//
//   2. Paginated drilldown (cursor-based, talent only for now)
//      - listCreditsForTalent(id, query)
//
// Productions drilldown isn't in Phase 1 — top 5 covers the embed and
// pagination is a Phase 2+ concern only if real producers exceed it.
// =============================================================================

const EMBEDDED_PANEL_LIMIT = 5;

@Injectable()
export class CreditsService {
  constructor(private readonly repo: CreditsRepository) {}

  async getEmbeddedCreditsForTalent(
    talentId: string,
  ): Promise<{ credits: CreditView[]; creditsTotal: number }> {
    const [rows, creditsTotal] = await Promise.all([
      this.repo.listCreditsForTalent({ talentId, limit: EMBEDDED_PANEL_LIMIT }),
      this.repo.countCreditsForTalent(talentId),
    ]);
    // findMany returned `limit + 1` rows; trim back to limit. We don't need
    // a cursor here — the embedded panel is fixed-size.
    const trimmed = rows.slice(0, EMBEDDED_PANEL_LIMIT);
    return {
      credits: trimmed.map(toCreditView),
      creditsTotal,
    };
  }

  async getEmbeddedProductionsForProducer(
    producerId: string,
  ): Promise<{ productions: ProductionView[]; productionsTotal: number }> {
    const [rows, productionsTotal] = await Promise.all([
      this.repo.listProductionsForProducer(producerId, EMBEDDED_PANEL_LIMIT),
      this.repo.countProductionsForProducer(producerId),
    ]);
    return {
      productions: rows.map(toProductionView),
      productionsTotal,
    };
  }

  async listCreditsForTalent(
    talentId: string,
    query: CreditListQuery,
  ): Promise<CreditList> {
    const rows = await this.repo.listCreditsForTalent({
      talentId,
      cursorId: query.cursor,
      limit: query.limit,
    });
    const hasMore = rows.length > query.limit;
    const items = hasMore ? rows.slice(0, query.limit) : rows;
    const nextCursor =
      hasMore && items.length > 0 ? items[items.length - 1].id : null;
    return {
      items: items.map(toCreditView),
      nextCursor,
    };
  }
}
