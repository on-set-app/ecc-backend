import { Injectable } from "@nestjs/common";
import type { Booking, ProducerProfile, Project, Role } from "@prisma/client";

import { PrismaService } from "../../infra/prisma/prisma.service";

// =============================================================================
// CreditsRepository — Prisma reads only.
// -----------------------------------------------------------------------------
// Credits  : COMPLETED bookings for a talent, joined to role + project +
//            producer. Cursor pagination by booking id, sorted by
//            completedAt DESC + id DESC for stable tie-breaking.
//
// Productions: aggregate of COMPLETED bookings for a producer, grouped by
//              project. Uses raw SQL since Prisma's groupBy can't express
//              COUNT(DISTINCT talentId) cleanly. Returns one row per project.
//
// Visibility rules (live-query, no caching for now):
//   - Booking.completedAt must be non-null (defensive vs. legacy data).
//   - Project.deletedAt must be null (don't surface scrubbed projects).
//   - Booking.status must be COMPLETED.
//   - Productions only: not with a talent who has blocked the producer
//     (round 4 simplification 02: a blocked pair's bookings do not count as
//     booked while the block lasts). A talent's own credits keep them.
//   - Soft-deleted producers still appear in talent credits — talent's
//     work history is theirs to keep even if the company shut down.
// =============================================================================

// `completedAt` is narrowed to non-null because the repository's WHERE
// clause filters it out. Encoding the invariant in the type keeps the
// mapper a pure projection — any caller who attempts to construct a
// CreditRow without satisfying the invariant fails at compile time.
//
// Producer is reached via Booking.producer (direct FK). The same
// ProducerProfile row is also reachable via role.project.producer, but
// they're contractually identical in ECC's model — the booking always
// belongs to the project's producer — so we only fetch one source.
export type CreditRow = Omit<Booking, "completedAt"> & {
  completedAt: Date;
  role: Role & { project: Project };
  producer: ProducerProfile;
};

export interface ProductionRow {
  projectId: string;
  projectTitle: string;
  projectType: string;
  projectTypeKey: string;
  city: string;
  talentCount: number;
  lastCompletedAt: Date;
}

export interface CreditsListFilter {
  readonly talentId: string;
  readonly cursorId?: string;
  readonly limit: number;
}

@Injectable()
export class CreditsRepository {
  constructor(private readonly prisma: PrismaService) {}

  listCreditsForTalent(filter: CreditsListFilter): Promise<CreditRow[]> {
    return this.prisma.booking.findMany({
      where: {
        talentId: filter.talentId,
        status: "COMPLETED",
        completedAt: { not: null },
        role: { project: { deletedAt: null } },
      },
      include: {
        role: { include: { project: true } },
        producer: true,
      },
      orderBy: [{ completedAt: "desc" }, { id: "desc" }],
      take: filter.limit + 1, // +1 to detect hasMore for cursor pagination
      ...(filter.cursorId ? { cursor: { id: filter.cursorId }, skip: 1 } : {}),
    }) as Promise<CreditRow[]>;
  }

  countCreditsForTalent(talentId: string): Promise<number> {
    return this.prisma.booking.count({
      where: {
        talentId,
        status: "COMPLETED",
        completedAt: { not: null },
        role: { project: { deletedAt: null } },
      },
    });
  }

  /**
   * Productions are project-grouped aggregates. We use raw SQL so we can
   * express COUNT(DISTINCT b."talentId") in a single round-trip — Prisma's
   * groupBy can't do distinct counts of a non-grouped column.
   *
   * The query returns at most `limit` rows, sorted by most-recent
   * completion. No cursor for now: producers with > limit projects on
   * ECC are rare; pagination lands when we see one.
   */
  async listProductionsForProducer(
    producerId: string,
    limit: number,
  ): Promise<ProductionRow[]> {
    const rows = await this.prisma.$queryRaw<
      Array<{
        projectId: string;
        projectTitle: string;
        projectType: string;
        projectTypeKey: string;
        city: string;
        talentCount: bigint;
        lastCompletedAt: Date;
      }>
    >`
      SELECT
        p."id"          AS "projectId",
        p."title"       AS "projectTitle",
        p."type"::text  AS "projectType",
        p."typeKey"     AS "projectTypeKey",
        -- Project.city is nullable (decision 6: a draft may lack it). A
        -- COMPLETED booking only exists past submit, which requires it; the
        -- COALESCE is the explicit fallback of published-location.ts, so the
        -- row type below stays honest.
        COALESCE(p."city", '') AS "city",
        COUNT(DISTINCT b."talentId") AS "talentCount",
        MAX(b."completedAt")         AS "lastCompletedAt"
      FROM "Project" p
      JOIN "Role" r       ON r."projectId" = p."id"
      JOIN "Booking" b    ON b."roleId" = r."id"
      JOIN "TalentProfile" t ON t."id" = b."talentId"
      WHERE p."producerId" = ${producerId}
        AND p."deletedAt" IS NULL
        AND b."status" = 'COMPLETED'
        AND b."completedAt" IS NOT NULL
        AND NOT (${producerId} = ANY(t."blockedProducers"))
      GROUP BY p."id", p."title", p."type", p."typeKey", p."city"
      ORDER BY MAX(b."completedAt") DESC, p."id" DESC
      LIMIT ${limit}
    `;

    return rows.map((r) => ({
      projectId: r.projectId,
      projectTitle: r.projectTitle,
      projectType: r.projectType,
      projectTypeKey: r.projectTypeKey,
      city: r.city,
      talentCount: Number(r.talentCount),
      lastCompletedAt: r.lastCompletedAt,
    }));
  }

  async countProductionsForProducer(producerId: string): Promise<number> {
    const rows = await this.prisma.$queryRaw<Array<{ total: bigint }>>`
      SELECT COUNT(DISTINCT p."id")::bigint AS "total"
      FROM "Project" p
      JOIN "Role" r    ON r."projectId" = p."id"
      JOIN "Booking" b ON b."roleId" = r."id"
      JOIN "TalentProfile" t ON t."id" = b."talentId"
      WHERE p."producerId" = ${producerId}
        AND p."deletedAt" IS NULL
        AND b."status" = 'COMPLETED'
        AND b."completedAt" IS NOT NULL
        AND NOT (${producerId} = ANY(t."blockedProducers"))
    `;
    return Number(rows[0]?.total ?? 0n);
  }
}
