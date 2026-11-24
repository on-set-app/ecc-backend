import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import { PrismaService } from "../../../infra/prisma/prisma.service";
import { SKILL_TAXONOMY_META_ID } from "../../skill-taxonomy/skill-taxonomy.repository";

// =============================================================================
// Write side of the skills taxonomy: the revision-bumping transaction and the
// set-based SQL the admin services need (usage counts, level stripping,
// reorders). Simple row reads/writes stay in the services, on the `tx` this
// hands them.
// =============================================================================

export type TaxonomyTx = Prisma.TransactionClient;
type Db = PrismaService | TaxonomyTx;

/** Tables whose rows carry a sibling `position`. */
export const ORDERED_TAXONOMY_TABLES = {
  GROUP: "SkillGroup",
  SECTION: "SkillSection",
  SKILL: "Skill",
} as const satisfies Record<string, string>;
export type OrderedTaxonomyTable =
  (typeof ORDERED_TAXONOMY_TABLES)[keyof typeof ORDERED_TAXONOMY_TABLES];

export interface SkillUsage {
  /** Talent profiles holding the value in skills or skillsDetailed. */
  talents: number;
  /** Roles listing it as required or preferred. */
  roles: number;
  /** skillsDetailed picks of it that carry a level. */
  leveledPicks: number;
}

export const NO_SKILL_USAGE: SkillUsage = {
  talents: 0,
  roles: 0,
  leveledPicks: 0,
};

/** A level strip touches every talent row holding the skill: allow time. */
const WRITE_TIMEOUT_MS = 20_000;
const WRITE_MAX_WAIT_MS = 10_000;

interface TalentUsageRow {
  value: string;
  talents: number;
  leveled: number;
}

interface RoleUsageRow {
  value: string;
  roles: number;
}

@Injectable()
export class SkillTaxonomyWriteRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Runs `fn` in one transaction that first bumps the taxonomy revision.
   * Bumping first takes the meta row lock, so concurrent taxonomy writes run
   * one after another, and each statement after the lock sees what the
   * previous writer committed (READ COMMITTED reads per statement) — the
   * duplicate / emptiness / stale-order checks cannot race. A failed check
   * rolls the bump back with everything else.
   */
  write<T>(fn: (tx: TaxonomyTx) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.skillTaxonomyMeta.upsert({
          where: { id: SKILL_TAXONOMY_META_ID },
          create: { id: SKILL_TAXONOMY_META_ID, revision: 1 },
          update: { revision: { increment: 1 } },
        });
        return fn(tx);
      },
      { timeout: WRITE_TIMEOUT_MS, maxWait: WRITE_MAX_WAIT_MS },
    );
  }

  /** Usage per stored value, for the given values only (two grouped queries). */
  async usageByValue(
    db: Db,
    values: readonly string[],
  ): Promise<Map<string, SkillUsage>> {
    const usage = new Map<string, SkillUsage>();
    if (values.length === 0) return usage;
    const wanted = [...values];

    const talentRows = await db.$queryRaw<TalentUsageRow[]>`
      SELECT p.value,
             COUNT(DISTINCT p.talent_id)::int AS talents,
             COUNT(*) FILTER (WHERE p.leveled)::int AS leveled
      FROM (
        SELECT t.id AS talent_id, s.value, false AS leveled
        FROM "TalentProfile" t
        CROSS JOIN LATERAL unnest(t.skills) AS s(value)
        UNION ALL
        SELECT t.id, e.pick->>'skill', (e.pick->>'level') IS NOT NULL
        FROM "TalentProfile" t
        CROSS JOIN LATERAL jsonb_array_elements(
          CASE WHEN jsonb_typeof(t."skillsDetailed") = 'array'
               THEN t."skillsDetailed" ELSE '[]'::jsonb END
        ) AS e(pick)
      ) p
      WHERE p.value = ANY(${wanted}::text[])
      GROUP BY p.value`;

    const roleRows = await db.$queryRaw<RoleUsageRow[]>`
      SELECT v.value, COUNT(DISTINCT r.id)::int AS roles
      FROM "Role" r
      CROSS JOIN LATERAL (
        SELECT unnest(r."requiredSkills")
        UNION
        SELECT unnest(r."preferredSkills")
      ) AS v(value)
      WHERE v.value = ANY(${wanted}::text[])
      GROUP BY v.value`;

    for (const row of talentRows) {
      usage.set(row.value, {
        ...NO_SKILL_USAGE,
        talents: row.talents,
        leveledPicks: row.leveled,
      });
    }
    for (const row of roleRows) {
      usage.set(row.value, {
        ...(usage.get(row.value) ?? NO_SKILL_USAGE),
        roles: row.roles,
      });
    }
    return usage;
  }

  /**
   * Drops the `level` of every stored skillsDetailed pick of `values` whose
   * level is not in `allowed` (empty = drop all). Pick order and the
   * `skills` mirror are untouched (values do not change). Returns the number
   * of talent profiles rewritten.
   */
  stripLevels(
    tx: TaxonomyTx,
    values: readonly string[],
    allowed: readonly string[],
  ): Promise<number> {
    if (values.length === 0) return Promise.resolve(0);
    const skills = [...values];
    const levels = [...allowed];
    // CASE guards jsonb_array_elements from a non-array value (bad data).
    return tx.$executeRaw`
      UPDATE "TalentProfile" t
      SET "skillsDetailed" = COALESCE((
            SELECT jsonb_agg(
                     CASE WHEN e.pick->>'skill' = ANY(${skills}::text[])
                           AND e.pick->>'level' IS NOT NULL
                           AND NOT (e.pick->>'level' = ANY(${levels}::text[]))
                          THEN e.pick - 'level'
                          ELSE e.pick END
                     ORDER BY e.ord)
            FROM jsonb_array_elements(t."skillsDetailed")
                 WITH ORDINALITY AS e(pick, ord)
          ), '[]'::jsonb),
          "updatedAt" = CURRENT_TIMESTAMP
      WHERE CASE WHEN jsonb_typeof(t."skillsDetailed") = 'array' THEN EXISTS (
              SELECT 1
              FROM jsonb_array_elements(t."skillsDetailed") AS e(pick)
              WHERE e.pick->>'skill' = ANY(${skills}::text[])
                AND e.pick->>'level' IS NOT NULL
                AND NOT (e.pick->>'level' = ANY(${levels}::text[]))
            ) ELSE false END`;
  }

  /** position = index in `ids`, one statement. */
  async applyOrder(
    tx: TaxonomyTx,
    table: OrderedTaxonomyTable,
    ids: readonly string[],
  ): Promise<void> {
    const ordered = [...ids];
    await tx.$executeRaw`
      UPDATE ${Prisma.raw(`"${table}"`)} AS n
      SET "position" = o.ord - 1, "updatedAt" = CURRENT_TIMESTAMP
      FROM unnest(${ordered}::text[]) WITH ORDINALITY AS o(id, ord)
      WHERE n.id = o.id`;
  }

  async nextGroupPosition(tx: TaxonomyTx): Promise<number> {
    const max = await tx.skillGroup.aggregate({ _max: { position: true } });
    return (max._max.position ?? -1) + 1;
  }

  async nextSectionPosition(tx: TaxonomyTx, groupId: string): Promise<number> {
    const max = await tx.skillSection.aggregate({
      where: { groupId },
      _max: { position: true },
    });
    return (max._max.position ?? -1) + 1;
  }

  async nextSkillPosition(tx: TaxonomyTx, sectionId: string): Promise<number> {
    const max = await tx.skill.aggregate({
      where: { sectionId },
      _max: { position: true },
    });
    return (max._max.position ?? -1) + 1;
  }
}
