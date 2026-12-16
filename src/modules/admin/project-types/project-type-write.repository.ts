import { Injectable } from "@nestjs/common";
import { Prisma, type ProjectType } from "@prisma/client";

import { PrismaService } from "../../../infra/prisma/prisma.service";
import { PROJECT_TYPE_TAXONOMY_META_ID } from "../../project-type-taxonomy/seed/project-type-migration-sql";

// =============================================================================
// Write side of the project type list: the revision-bumping transaction and
// the set-based SQL the admin services need (usage counts, reorders, the
// legacy-type rewrite). Simple row reads/writes stay in the services, on the
// `tx` this hands them.
// =============================================================================

export type ProjectTypeTx = Prisma.TransactionClient;

/** Tables whose rows carry a sibling `position`. */
export const ORDERED_PROJECT_TYPE_TABLES = {
  GROUP: "ProjectTypeGroup",
  TYPE: "ProjectTypeEntry",
} as const satisfies Record<string, string>;
export type OrderedProjectTypeTable =
  (typeof ORDERED_PROJECT_TYPE_TABLES)[keyof typeof ORDERED_PROJECT_TYPE_TABLES];

export interface ProjectTypeUsage {
  projects: number;
  savedSearches: number;
  credits: number;
}

export const NO_PROJECT_TYPE_USAGE: ProjectTypeUsage = {
  projects: 0,
  savedSearches: 0,
  credits: 0,
};

/** A legacy-type rewrite touches every project of the type: allow time. */
const WRITE_TIMEOUT_MS = 20_000;
const WRITE_MAX_WAIT_MS = 10_000;

interface KeyCountRow {
  key: string;
  n: number;
}

@Injectable()
export class ProjectTypeWriteRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Runs `fn` in one transaction that first bumps the revision. Bumping
   * first takes the meta row lock, so concurrent writes run one after
   * another and every check after it sees what the previous writer
   * committed (same reasoning as SkillTaxonomyWriteRepository.write). A
   * failed check rolls the bump back with everything else.
   */
  write<T>(fn: (tx: ProjectTypeTx) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.projectTypeTaxonomyMeta.upsert({
          where: { id: PROJECT_TYPE_TAXONOMY_META_ID },
          create: { id: PROJECT_TYPE_TAXONOMY_META_ID, revision: 1 },
          update: { revision: { increment: 1 } },
        });
        return fn(tx);
      },
      { timeout: WRITE_TIMEOUT_MS, maxWait: WRITE_MAX_WAIT_MS },
    );
  }

  /** position = index in `ids`, one statement. */
  async applyOrder(
    tx: ProjectTypeTx,
    table: OrderedProjectTypeTable,
    ids: readonly string[],
  ): Promise<void> {
    const ordered = [...ids];
    await tx.$executeRaw`
      UPDATE ${Prisma.raw(`"${table}"`)} AS n
      SET "position" = o.ord - 1, "updatedAt" = CURRENT_TIMESTAMP
      FROM unnest(${ordered}::text[]) WITH ORDINALITY AS o(id, ord)
      WHERE n.id = o.id`;
  }

  async nextGroupPosition(tx: ProjectTypeTx): Promise<number> {
    const max = await tx.projectTypeGroup.aggregate({
      _max: { position: true },
    });
    return (max._max.position ?? -1) + 1;
  }

  async nextTypePosition(tx: ProjectTypeTx, groupId: string): Promise<number> {
    const max = await tx.projectTypeEntry.aggregate({
      where: { groupId },
      _max: { position: true },
    });
    return (max._max.position ?? -1) + 1;
  }

  /**
   * Row-locks every project of `key`. Call it before changing the key's
   * entry: projects first, then the entry, which is the order a producer's
   * write takes them in (its row, then the sync trigger's FOR SHARE on the
   * entry), so the two queue up instead of deadlocking.
   */
  async lockProjectsOfKey(tx: ProjectTypeTx, key: string): Promise<void> {
    await tx.$queryRaw`
      SELECT "id" FROM "Project" WHERE "typeKey" = ${key} FOR UPDATE`;
  }

  /**
   * Every project of `key` (deleted ones too) now reads `legacyType` as its
   * `type`. Run after the entry itself changed, in the same transaction: the
   * sync trigger then sees a `type` that matches the key and leaves the key
   * alone. `updatedAt` is not touched — the producer changed nothing.
   */
  rewriteLegacyType(
    tx: ProjectTypeTx,
    key: string,
    legacyType: ProjectType,
  ): Promise<number> {
    return tx.$executeRaw`
      UPDATE "Project"
      SET "type" = ${legacyType}::"ProjectType"
      WHERE "typeKey" = ${key} AND "type" <> ${legacyType}::"ProjectType"`;
  }

  /**
   * Usage per key, three grouped counts: live projects, saved searches that
   * filter on the key, and credits (COMPLETED bookings on live projects —
   * the rows talent profiles list, same rule as CreditsRepository).
   */
  async usageByKey(): Promise<Map<string, ProjectTypeUsage>> {
    const [projects, searches, credits] = await Promise.all([
      this.prisma.$queryRaw<KeyCountRow[]>`
        SELECT p."typeKey" AS key, COUNT(*)::int AS n
        FROM "Project" p
        WHERE p."deletedAt" IS NULL
        GROUP BY p."typeKey"`,
      this.prisma.$queryRaw<KeyCountRow[]>`
        SELECT s."filters"->>'projectTypeKey' AS key, COUNT(*)::int AS n
        FROM "SavedSearch" s
        WHERE s."filters"->>'projectTypeKey' IS NOT NULL
        GROUP BY 1`,
      this.prisma.$queryRaw<KeyCountRow[]>`
        SELECT p."typeKey" AS key, COUNT(*)::int AS n
        FROM "Booking" b
        JOIN "Role" r ON r."id" = b."roleId"
        JOIN "Project" p ON p."id" = r."projectId"
        WHERE b."status" = 'COMPLETED'
          AND b."completedAt" IS NOT NULL
          AND p."deletedAt" IS NULL
        GROUP BY p."typeKey"`,
    ]);
    const usage = new Map<string, ProjectTypeUsage>();
    const add = (rows: KeyCountRow[], field: keyof ProjectTypeUsage) => {
      for (const row of rows) {
        usage.set(row.key, {
          ...(usage.get(row.key) ?? NO_PROJECT_TYPE_USAGE),
          [field]: row.n,
        });
      }
    };
    add(projects, "projects");
    add(searches, "savedSearches");
    add(credits, "credits");
    return usage;
  }
}
