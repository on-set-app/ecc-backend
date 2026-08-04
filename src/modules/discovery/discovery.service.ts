import { Injectable } from '@nestjs/common';
import type { ApplicationStatus } from '@prisma/client';

import {
  normalizeTalentCategories,
  type DiscoverRoleView,
  type DiscoverRolesQuery,
  type DiscoverRolesResult,
} from '@shared';

import { NotFoundError } from '../../common/errors/app-error';
import { decodeCursor, encodeCursor } from '../../common/pagination/cursor';
import { TalentRepository } from '../talent/talent.repository';

import {
  DiscoveryRepository,
  type DiscoverableRoleRow,
} from './discovery.repository';

// =============================================================================
// DiscoveryService — talent-side role browse (Sprint 5).
// -----------------------------------------------------------------------------
// Pure read service: takes a query + the actor's userId, returns a paginated
// `DiscoverRolesResult`. The actor's existing applications are joined into
// each row so the role detail UI can branch on "you applied" without a
// second round-trip.
// =============================================================================
@Injectable()
export class DiscoveryService {
  constructor(
    private readonly repo: DiscoveryRepository,
    private readonly talents: TalentRepository,
  ) {}

  async listOpenRoles(
    userId: string,
    query: DiscoverRolesQuery,
  ): Promise<DiscoverRolesResult> {
    const cursor = decodeCursor(query.cursor);
    const rows = await this.repo.listOpen({
      category: query.category,
      gender: query.gender,
      governorate: query.governorate,
      cursorId: cursor?.id,
      limit: query.limit,
    });

    const hasMore = rows.length > query.limit;
    const visible = hasMore ? rows.slice(0, query.limit) : rows;
    const statusByRoleId = await this.fetchApplicationStatusByRoleId(
      userId,
      visible.map((r) => r.id),
    );
    const items = visible.map((r) =>
      toDiscoverRoleView(r, statusByRoleId.get(r.id) ?? null),
    );
    const nextCursor =
      hasMore && items.length > 0
        ? encodeCursor({ id: items[items.length - 1].id })
        : null;

    return { items, nextCursor };
  }

  /**
   * Read a single open role + the actor's application status (if any).
   * 404 hides "closed" / "non-PUBLISHED" / "missing" so we don't leak
   * project state to the talent.
   */
  async getOpenRole(userId: string, id: string): Promise<DiscoverRoleView> {
    const row = await this.repo.findOpenById(id);
    if (!row) throw new NotFoundError('Role not found');
    const myStatus = await this.findMyApplicationStatus(userId, id);
    return toDiscoverRoleView(row, myStatus);
  }

  /**
   * Resolve the actor's TalentProfile id (cheap cache hit on findByUserId)
   * and look up their existing application for `roleId`. Producers + users
   * without a talent profile naturally return null — they can't have
   * applied, so the field is meaningfully empty.
   */
  private async findMyApplicationStatus(
    userId: string,
    roleId: string,
  ): Promise<ApplicationStatus | null> {
    const talent = await this.talents.findByUserId(userId);
    if (!talent) return null;
    const row = await this.repo.findApplicationStatus(roleId, talent.id);
    return row?.status ?? null;
  }

  /**
   * Bulk variant — one query for all roles in the page. Returns a Map
   * keyed by roleId → status. Missing entries mean "not applied".
   */
  private async fetchApplicationStatusByRoleId(
    userId: string,
    roleIds: readonly string[],
  ): Promise<Map<string, ApplicationStatus>> {
    const out = new Map<string, ApplicationStatus>();
    if (roleIds.length === 0) return out;
    const talent = await this.talents.findByUserId(userId);
    if (!talent) return out;
    const rows = await this.repo.findApplicationStatusesForTalent(
      talent.id,
      roleIds,
    );
    for (const row of rows) out.set(row.roleId, row.status);
    return out;
  }
}

function toDiscoverRoleView(
  row: DiscoverableRoleRow,
  myStatus: ApplicationStatus | null,
): DiscoverRoleView {
  // Read-boundary normalization: the PG enum still carries the legacy
  // values on paper, so map to canonical defensively (no-op post-backfill).
  const categories = normalizeTalentCategories(
    row.categories?.length ? row.categories : [row.category],
  );
  return {
    id: row.id,
    title: row.title,
    category: categories[0],
    categories,
    gender: row.gender ?? null,
    ageMin: row.ageMin ?? null,
    ageMax: row.ageMax ?? null,
    payStatus: row.payStatus,
    payAmountEgp: row.payAmountEgp ?? null,
    headcount: row.headcount,
    description: row.description,
    createdAt: row.createdAt.toISOString(),
    project: {
      id: row.project.id,
      title: row.project.title,
      type: row.project.type,
      city: row.project.city,
      governorate: row.project.governorate,
      shootStart: row.project.shootStart?.toISOString() ?? null,
      shootEnd: row.project.shootEnd?.toISOString() ?? null,
      producer: {
        id: row.project.producer.id,
        companyName: row.project.producer.companyName,
        verified: row.project.producer.verified,
      },
    },
    myApplicationStatus: myStatus,
  };
}
