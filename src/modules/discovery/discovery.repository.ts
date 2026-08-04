import { Injectable } from '@nestjs/common';
import type {
  ApplicationStatus,
  Gender,
  Prisma,
  ProducerProfile,
  Project,
  Role,
  TalentCategory,
} from '@prisma/client';

import { PrismaService } from '../../infra/prisma/prisma.service';

export interface DiscoverFilter {
  readonly category?: TalentCategory;
  readonly gender?: Gender;
  readonly governorate?: string;
  readonly cursorId?: string;
  readonly limit: number;
}

// Project + producer joined in one query so the discovery card can show
// producer name + verified flag without a per-row N+1.
export type DiscoverableRoleRow = Role & {
  project: Project & { producer: ProducerProfile };
};

@Injectable()
export class DiscoveryRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Fetch open roles for the talent feed.
   *
   * "Open" means:
   *   - Role's parent project status = PUBLISHED
   *   - Role's parent project deletedAt = null (defensive)
   *   - Role's closedAt = null
   *
   * Performance:
   *   - Sorted by createdAt DESC + id DESC for stable cursor pagination
   *     (timestamps can collide; the secondary id key prevents skip/dup).
   *   - +1 row beyond the limit so the caller can derive nextCursor
   *     without a count query.
   *   - The `role.project` relation is included in one query (no N+1).
   *
   * Filters:
   *   - category   → exact match on Role.category enum
   *   - gender     → exact match on Role.gender (talent's matching gender)
   *   - governorate → exact match on Project.governorate (location facet
   *                   is on the project, not the role)
   */
  /**
   * Read a single open role by id. Returns null if the role doesn't
   * exist, has been closed, or its parent project isn't PUBLISHED.
   * Used by the talent role detail screen.
   */
  findOpenById(id: string): Promise<DiscoverableRoleRow | null> {
    return this.prisma.role.findFirst({
      where: {
        id,
        closedAt: null,
        project: { deletedAt: null, status: 'PUBLISHED' },
      },
      include: { project: { include: { producer: true } } },
    });
  }

  /**
   * Find a single application by (roleId, talentId) — used to populate
   * `myApplicationStatus` on a DiscoverRoleView for the role detail page.
   * Returns null if the talent hasn't applied to this role.
   */
  findApplicationStatus(
    roleId: string,
    talentId: string,
  ): Promise<{ status: ApplicationStatus } | null> {
    return this.prisma.application.findUnique({
      where: { roleId_talentId: { roleId, talentId } },
      select: { status: true },
    });
  }

  /**
   * Bulk variant — for the list endpoint, fetch all applications the
   * talent has against any of the roles we're about to return. Avoids
   * N+1: one extra query covers all rows.
   */
  findApplicationStatusesForTalent(
    talentId: string,
    roleIds: readonly string[],
  ): Promise<Array<{ roleId: string; status: ApplicationStatus }>> {
    if (roleIds.length === 0) return Promise.resolve([]);
    return this.prisma.application.findMany({
      where: { talentId, roleId: { in: [...roleIds] } },
      select: { roleId: true, status: true },
    });
  }

  listOpen(filter: DiscoverFilter): Promise<DiscoverableRoleRow[]> {
    const where: Prisma.RoleWhereInput = {
      closedAt: null,
      project: {
        deletedAt: null,
        status: 'PUBLISHED',
        ...(filter.governorate ? { governorate: filter.governorate } : {}),
      },
      // ON-SET Phase 2: filter targets categories[] (GIN-indexed). The
      // backfill guarantees categories ⊇ {category} on every row, so this
      // strictly widens the old scalar match once multi-category roles ship.
      ...(filter.category ? { categories: { has: filter.category } } : {}),
      ...(filter.gender ? { gender: filter.gender } : {}),
    };
    return this.prisma.role.findMany({
      where,
      take: filter.limit + 1,
      ...(filter.cursorId
        ? { cursor: { id: filter.cursorId }, skip: 1 }
        : {}),
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: { project: { include: { producer: true } } },
    });
  }
  /**
   * Open roles of one project with the fields the role-match fan-out
   * needs (category for matching, title + producer name for rendering).
   */
  listOpenRolesForProject(projectId: string): Promise<
    Array<{
      id: string;
      title: string;
      category: string;
      project: { id: string; title: string; producer: { companyName: string } };
    }>
  > {
    return this.prisma.role.findMany({
      where: { projectId, closedAt: null, project: { status: 'PUBLISHED' } },
      select: {
        id: true,
        title: true,
        category: true,
        project: {
          select: {
            id: true,
            title: true,
            producer: { select: { companyName: true } },
          },
        },
      },
    });
  }

  /**
   * Talents eligible for a role-match alert: search-visible profiles whose
   * categories overlap the published roles'. Most-recently-active first so
   * the fan-out cap keeps the engaged users when a match set is huge.
   */
  findMatchingTalentUsers(
    categories: TalentCategory[],
    cap: number,
  ): Promise<Array<{ userId: string; categories: TalentCategory[] }>> {
    return this.prisma.talentProfile.findMany({
      where: {
        deletedAt: null,
        visibility: 'PUBLIC',
        categories: { hasSome: categories },
        OR: [
          { isMinor: false },
          { AND: [{ isMinor: true }, { guardianConsentStatus: 'APPROVED' }] },
        ],
      },
      select: { userId: true, categories: true },
      orderBy: { lastActiveAt: 'desc' },
      take: cap,
    });
  }
}
