import { readFileSync } from "node:fs";
import { join } from "node:path";

import { SKILL_TAXONOMY_SEED, type SkillTaxonomyView } from "@shared";

import {
  buildSkillTaxonomyMigrationSql,
  buildSkillTaxonomySeedSql,
  SKILL_TAXONOMY_MIGRATION_ARCHIVED_VALUES,
  SKILL_TAXONOMY_MIGRATION_FILE,
} from "./skill-taxonomy-migration-sql";

const REPO_ROOT = join(__dirname, "../../../..");

function tinySeed(): SkillTaxonomyView {
  return {
    revision: 0,
    levelScales: [],
    groups: [
      {
        id: "skg_x",
        slug: "x",
        icon: "star",
        name: { ar: "مجموعة", en: "O'Group" },
        audience: "ADULTS",
        archived: false,
        sections: [
          {
            id: "sks_x_0",
            title: null,
            levels: "PRO",
            skills: [
              {
                id: "sk_x_0_0",
                value: "قيمة",
                label: { ar: "تسمية", en: "Rock 'n' roll" },
                warn: true,
                hideForKids: false,
                archived: true,
              },
            ],
          },
        ],
      },
    ],
  };
}

describe("buildSkillTaxonomySeedSql", () => {
  it("inserts every seed group, section and skill idempotently", () => {
    const sql = buildSkillTaxonomySeedSql(SKILL_TAXONOMY_SEED);
    for (const group of SKILL_TAXONOMY_SEED.groups) {
      expect(sql).toContain(`'${group.id}'`);
      for (const section of group.sections) {
        expect(sql).toContain(`'${section.id}'`);
        for (const skill of section.skills) {
          expect(sql).toContain(`'${skill.id}'`);
        }
      }
    }
    const inserts = sql.match(/INSERT INTO/g) ?? [];
    const conflicts = sql.match(/ON CONFLICT DO NOTHING/g) ?? [];
    expect(conflicts.length).toBe(inserts.length);
  });

  it("takes labels, flags and order from the seed it is given", () => {
    const sql = buildSkillTaxonomySeedSql(tinySeed());
    expect(sql).toContain(
      `('skg_x', 'x', 'star', 'مجموعة', 'O''Group', 'ADULTS', 0, NULL, CURRENT_TIMESTAMP)`,
    );
    expect(sql).toContain(
      `('sks_x_0', 'skg_x', NULL, NULL, 'PRO', 0, CURRENT_TIMESTAMP)`,
    );
    expect(sql).toContain(
      `('sk_x_0_0', 'قيمة', 'تسمية', 'Rock ''n'' roll', 'sks_x_0', 0, true, false, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
    );
  });

  it("starts the revision counter at 1", () => {
    expect(buildSkillTaxonomySeedSql(tinySeed())).toContain(
      `INSERT INTO "SkillTaxonomyMeta" ("id", "revision", "updatedAt") VALUES (1, 1, CURRENT_TIMESTAMP) ON CONFLICT DO NOTHING;`,
    );
  });
});

describe("committed skill taxonomy migration", () => {
  it("matches the generator output (run `pnpm data:skill-taxonomy-sql` after a seed change)", () => {
    const committed = readFileSync(
      join(REPO_ROOT, SKILL_TAXONOMY_MIGRATION_FILE),
      "utf8",
    );
    expect(committed).toBe(buildSkillTaxonomyMigrationSql(SKILL_TAXONOMY_SEED));
  });

  // Round 4 set 3 un-archived the voice skills in a later migration; the
  // seed follows, but the round-3 file is history and keeps them archived.
  it("keeps the voice skills archived as shipped, whatever the seed says", () => {
    const skillRow = (sql: string, value: string) =>
      sql
        .split("\n")
        .find(
          (line) =>
            line.trimStart().startsWith("('sk_") &&
            line.includes(`, '${value}', `),
        );
    const shipped = buildSkillTaxonomyMigrationSql(SKILL_TAXONOMY_SEED);
    const live = buildSkillTaxonomySeedSql(SKILL_TAXONOMY_SEED);
    for (const value of SKILL_TAXONOMY_MIGRATION_ARCHIVED_VALUES) {
      expect(skillRow(shipped, value)).toMatch(
        /, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP\),?$/,
      );
      expect(skillRow(live, value)).toMatch(/, NULL, CURRENT_TIMESTAMP\),?$/);
    }
  });
});
