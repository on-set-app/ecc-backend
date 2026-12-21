import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

import { SKILL_LEVELS, SkillLevelScaleValues } from "@shared";

import fixture from "../../../../test/fixtures/skill-taxonomy-import.fixture.json";

import {
  importedGroupId,
  importedSkillId,
} from "./skill-taxonomy-import-data.sql";
import {
  buildSkillTaxonomyImportSql,
  describeSkillTaxonomyImport,
  SKILL_LEVEL_SCALES_MIGRATION,
  SKILL_TAXONOMY_IMPORT_EXTENSION,
  SKILL_TAXONOMY_IMPORTS_DIR,
  skillTaxonomyImportMigrationFile,
  summarizeSkillTaxonomyImport,
} from "./skill-taxonomy-import-sql";
import {
  deployOrderIssues,
  isShippedMigration,
  LAST_SHIPPED_MIGRATION,
  UX_B3A_LEVEL_SCALES_MIGRATION,
} from "./skill-taxonomy-import-release";
import {
  parseSkillTaxonomyImport,
  type SkillTaxonomyImport,
} from "./skill-taxonomy-import.schema";

const REPO_ROOT = join(__dirname, "../../../..");
const MIGRATION = "20261220120000_fixture_import";
const content = parseSkillTaxonomyImport(fixture);

function sqlFor(file: SkillTaxonomyImport = content): string {
  return buildSkillTaxonomyImportSql(file, MIGRATION);
}

describe("imported node ids", () => {
  it("gives a new group the seed's skg_<slug> id", () => {
    expect(importedGroupId("background")).toBe("skg_background");
  });

  it("gives a new skill a stable id from its value", () => {
    const id = importedSkillId("أداء صوتي للألعاب");
    expect(id).toMatch(/^sk_[0-9a-f]{24}$/);
    expect(importedSkillId("أداء صوتي للألعاب")).toBe(id);
    expect(importedSkillId("دبلجة")).not.toBe(id);
  });
});

describe("summarizeSkillTaxonomyImport", () => {
  it("counts the file's nodes, scales and rewrites", () => {
    expect(summarizeSkillTaxonomyImport(content)).toEqual({
      groups: 4,
      archivedGroups: 0,
      sections: 6,
      sectionsByScale: {
        LANG: 0,
        PRO: 3,
        BACKGROUND: 1,
        LICENCE: 1,
        // UX phase B3a.
        STUNT: 0,
        ACCENT: 0,
        none: 1,
      },
      skills: 20,
      archivedSkills: 1,
      rewrites: 2,
    });
    expect(describeSkillTaxonomyImport(content).slice(-2)).toEqual([
      "  سيارة أوتوماتيك → سيارة مانيوال",
      "  قتال مسرحي → Stunts",
    ]);
  });
});

describe("buildSkillTaxonomyImportSql", () => {
  it("is one DO block that names its source and summary", () => {
    const sql = sqlFor();
    expect(sql.match(/^DO \$skill_taxonomy_import\$$/gm)).toHaveLength(1);
    expect(sql.endsWith("END\n$skill_taxonomy_import$;\n")).toBe(true);
    expect(sql).toContain(
      `--   prisma/skill-taxonomy-imports/${MIGRATION}.json\n`,
    );
    expect(sql).toContain("--   skills 20 (1 archived)\n");
    expect(sql).toContain("--     سيارة أوتوماتيك → سيارة مانيوال\n");
    expect(sql).toContain(`skill taxonomy import ${MIGRATION}:`);
  });

  it("is deterministic", () => {
    expect(sqlFor()).toBe(sqlFor(parseSkillTaxonomyImport(fixture)));
  });

  it("writes one row per node with the file's order, flags and scales", () => {
    const sql = sqlFor();
    expect(sql).toContain(
      `  ('skg_background', 'background', 'person.2', 'الخلفية المهنية', 'Professional background', 'ADULTS', 1, false)`,
    );
    expect(sql).toContain(
      `  ('sks_drive_0', 'drive', NULL, NULL, 'LICENCE', 0)`,
    );
    expect(sql).toContain(
      `  ('Stunts', '${importedSkillId("Stunts")}', 'sks_background_trades', 'مشاهد أكشن خطرة', 'Stunt work', 0, true, true, false)`,
    );
    expect(sql).toContain(
      `  ('فنون قتالية مختلطة', '${importedSkillId("فنون قتالية مختلطة")}', 'sks_sport_combat', 'فنون قتالية مختلطة', 'MMA', 8, false, false, true)`,
    );
    expect(sql).toContain(`  ('سيارة أوتوماتيك', 'سيارة مانيوال')`);
  });

  it("lists every stored level of every scale", () => {
    const sql = sqlFor();
    for (const scale of SkillLevelScaleValues) {
      for (const level of SKILL_LEVELS[scale].ar) {
        expect(sql).toContain(`  ('${scale}', '${level}')`);
      }
    }
  });

  it("escapes quotes and leaves out an empty rewrite table", () => {
    const quoted: SkillTaxonomyImport = {
      ...content,
      groups: [
        {
          ...content.groups[0]!,
          name: { ar: "أداء", en: "Rock 'n' roll" },
        },
      ],
      rewrites: [],
    };
    const sql = sqlFor(quoted);
    expect(sql).toContain(`'Rock ''n'' roll'`);
    expect(sql).not.toContain("INSERT INTO skill_import_rewrite");
    expect(sql).toContain("--   value rewrites 0\n");
  });

  it("bumps the revision only when the tree changed", () => {
    expect(sqlFor()).toMatch(
      /IF tree_rows > 0 THEN\n\s+INSERT INTO "SkillTaxonomyMeta"[\s\S]+"revision" = "SkillTaxonomyMeta"."revision" \+ 1/,
    );
  });

  it("refuses a bad migration name and content that would end the DO block", () => {
    expect(() => buildSkillTaxonomyImportSql(content, "skills")).toThrow(
      /migration folder name/,
    );
    expect(() =>
      buildSkillTaxonomyImportSql(content, "20261201120000_too_early"),
    ).toThrow(/must sort after 20261216121000_r4s3_skill_level_scales/);
    const hostile: SkillTaxonomyImport = {
      ...content,
      groups: [
        {
          ...content.groups[0]!,
          name: { ar: "أداء", en: "x$skill_taxonomy_import$" },
        },
      ],
    };
    expect(() => sqlFor(hostile)).toThrow(/may not contain/);
  });
});

describe("what has shipped", () => {
  const SCALES_SHIPPED = SKILL_LEVEL_SCALES_MIGRATION;
  const BEFORE_SCALES = "20261212110000_r4s2_producer_verification";

  it("freezes an import at or before the last shipped migration", () => {
    expect(isShippedMigration("20261212110000_a", "20261212110000_a")).toBe(
      true,
    );
    expect(isShippedMigration("20261201120000_a", "20261212110000_a")).toBe(
      true,
    );
    expect(isShippedMigration("20261220120000_a", "20261212110000_a")).toBe(
      false,
    );
  });

  it("refuses content using a scale whose enum value ships in the same deploy", () => {
    const issues = deployOrderIssues(content, BEFORE_SCALES);
    expect(issues).toHaveLength(2);
    expect(issues[0]).toMatch(
      /^BACKGROUND \(sks_background_trades\) comes from 20261216121000_r4s3_skill_level_scales, which has not shipped \(LAST_SHIPPED_MIGRATION is 20261212110000_r4s2_producer_verification\)/,
    );
    expect(issues[1]).toMatch(/^LICENCE \(sks_drive_0\) comes from/);
    expect(deployOrderIssues(content, SCALES_SHIPPED)).toEqual([]);
  });

  it("lets content on the shipped scales through", () => {
    const shippedScalesOnly: SkillTaxonomyImport = {
      ...content,
      groups: content.groups.filter((group) =>
        group.sections.every(
          (section) =>
            section.levels !== "BACKGROUND" && section.levels !== "LICENCE",
        ),
      ),
    };
    expect(shippedScalesOnly.groups.length).toBeGreaterThan(0);
    expect(deployOrderIssues(shippedScalesOnly, BEFORE_SCALES)).toEqual([]);
  });

  // UX phase B3a: STUNT and ACCENT follow the same rule.
  it("refuses a section on STUNT or ACCENT until their migration has shipped", () => {
    const [group] = content.groups;
    const onNewScales: SkillTaxonomyImport = {
      ...content,
      groups: [
        {
          ...group!,
          sections: [
            { ...group!.sections[0]!, levels: "STUNT" },
            { ...group!.sections[1]!, levels: "ACCENT" },
          ],
        },
      ],
    };
    const issues = deployOrderIssues(onNewScales, SCALES_SHIPPED);
    expect(issues).toHaveLength(2);
    expect(issues[0]).toMatch(
      new RegExp(`^STUNT \\(.+\\) comes from ${UX_B3A_LEVEL_SCALES_MIGRATION}`),
    );
    expect(issues[1]).toMatch(/^ACCENT \(/);
    expect(
      deployOrderIssues(onNewScales, UX_B3A_LEVEL_SCALES_MIGRATION),
    ).toEqual([]);
  });
});

describe("committed skill taxonomy imports", () => {
  it("know the migrations the release rules name", () => {
    for (const migration of [
      SKILL_LEVEL_SCALES_MIGRATION,
      UX_B3A_LEVEL_SCALES_MIGRATION,
      LAST_SHIPPED_MIGRATION,
    ]) {
      expect(existsSync(join(REPO_ROOT, "prisma/migrations", migration))).toBe(
        true,
      );
    }
  });

  // A shipped import is frozen: its migration ran as it is, so it is not
  // compared with today's generator.
  it("match the generator until they ship, and use only shipped scales (run `pnpm data:skill-taxonomy-import-sql`; once an import is on main, move LAST_SHIPPED_MIGRATION to it)", () => {
    const dir = join(REPO_ROOT, SKILL_TAXONOMY_IMPORTS_DIR);
    const files = existsSync(dir)
      ? readdirSync(dir).filter((f) =>
          f.endsWith(SKILL_TAXONOMY_IMPORT_EXTENSION),
        )
      : [];
    for (const file of files) {
      const migration = basename(file, SKILL_TAXONOMY_IMPORT_EXTENSION);
      const committed = join(
        REPO_ROOT,
        skillTaxonomyImportMigrationFile(migration),
      );
      if (isShippedMigration(migration)) {
        expect(existsSync(committed)).toBe(true);
        continue;
      }
      const raw: unknown = JSON.parse(readFileSync(join(dir, file), "utf8"));
      const imported = parseSkillTaxonomyImport(raw);
      expect(readFileSync(committed, "utf8")).toBe(
        buildSkillTaxonomyImportSql(imported, migration),
      );
      expect(deployOrderIssues(imported)).toEqual([]);
    }
  });
});
