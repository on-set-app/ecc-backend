import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

import { LEGACY_PROJECT_TYPE_MAP, PROJECT_TYPE_TAXONOMY_SEED } from "@shared";

import fixture from "../../../../test/fixtures/project-type-import.fixture.json";
import { generatedMigrationState } from "../project-type-shipped-migrations";
import {
  PROVISIONAL_LEGACY_PROJECT_TYPE_MAP,
  PROVISIONAL_PROJECT_TYPE_SEED,
} from "../seed/provisional-project-types";

import {
  buildProjectTypeImportSql,
  describeProjectTypeImport,
  PROJECT_TYPE_IMPORT_EXTENSION,
  PROJECT_TYPE_IMPORTS_DIR,
  projectTypeImportMigrationFile,
  projectTypeSeedFromImport,
  summarizeProjectTypeImport,
} from "./project-type-import-sql";
import {
  parseProjectTypeImport,
  type ProjectTypeImport,
} from "./project-type-import.schema";

const REPO_ROOT = join(__dirname, "../../../..");
const MIGRATION = "20261220130000_fixture_project_types";
const content = parseProjectTypeImport(fixture);

function sqlFor(file: ProjectTypeImport = content): string {
  return buildProjectTypeImportSql(file, MIGRATION);
}

/** Content files in the repo, oldest first, parsed. */
function committedImports(): { migration: string; raw: unknown }[] {
  const dir = join(REPO_ROOT, PROJECT_TYPE_IMPORTS_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((file) => file.endsWith(PROJECT_TYPE_IMPORT_EXTENSION))
    .sort()
    .map((file) => ({
      migration: basename(file, PROJECT_TYPE_IMPORT_EXTENSION),
      raw: JSON.parse(readFileSync(join(dir, file), "utf8")) as unknown,
    }));
}

describe("summarizeProjectTypeImport", () => {
  it("counts groups, types and archived nodes, and lists the map", () => {
    expect(summarizeProjectTypeImport(content)).toEqual({
      groups: 3,
      archivedGroups: 0,
      types: 12,
      archivedTypes: 1,
    });
    expect(describeProjectTypeImport(content)).toContain(
      "  FILM → FEATURE_FILM",
    );
  });
});

describe("buildProjectTypeImportSql", () => {
  it("is one DO block that names its source, summary and map", () => {
    const sql = sqlFor();
    expect(sql.match(/^DO \$project_type_import\$$/gm)).toHaveLength(1);
    expect(sql.endsWith("END\n$project_type_import$;\n")).toBe(true);
    expect(sql).toContain(
      `--   prisma/project-type-imports/${MIGRATION}.json\n`,
    );
    expect(sql).toContain("--   types 12 (1 archived)\n");
    expect(sql).toContain("--     TV → TV_SERIES\n");
    expect(sql).toContain(`project type import ${MIGRATION}:`);
  });

  it("is deterministic", () => {
    expect(sqlFor()).toBe(sqlFor(parseProjectTypeImport(fixture)));
  });

  it("writes one row per node with its order, legacy type and flags, quoting safely", () => {
    const sql = sqlFor();
    expect(sql).toContain(
      `    ('ptg_tv', 'tv', 'تلفزيون', 'Television', 1, false)`,
    );
    expect(sql).toContain(
      `    ('WEB', 'pt_web', 'tv', 'ويب سيريز', 'Web series', 'WEB', 2, false)`,
    );
    expect(sql).toContain(
      `    ('RADIO_AD', 'pt_radio_ad', 'general', 'إعلان راديو', 'Radio ad''s spot', 'COMMERCIAL', 5, true)`,
    );
    expect(sql).toContain(`    ('FILM', 'FEATURE_FILM')`);
  });

  it("captures the old map before replacing it, and replaces it only when it changed", () => {
    const sql = sqlFor();
    const capture = sql.indexOf(`"project_type_legacy_key"(v)`);
    const replace = sql.indexOf(
      `CREATE OR REPLACE FUNCTION "project_type_legacy_key"`,
    );
    expect(capture).toBeGreaterThan(0);
    expect(replace).toBeGreaterThan(capture);
    expect(sql).toMatch(/IF map_changes > 0 THEN\n\s+CREATE OR REPLACE/);
    expect(sql).toContain(`WHEN 'TV' THEN 'TV_SERIES'`);
  });

  it("locks the revision row and the project table before writing", () => {
    const sql = sqlFor();
    const lockMeta = sql.indexOf(
      `FROM "ProjectTypeTaxonomyMeta" WHERE "id" = 1 FOR UPDATE`,
    );
    const lockProjects = sql.indexOf(
      `LOCK TABLE "Project" IN SHARE ROW EXCLUSIVE MODE`,
    );
    const firstWrite = sql.indexOf(`INSERT INTO "ProjectTypeGroup"`);
    expect(lockMeta).toBeGreaterThan(0);
    expect(lockProjects).toBeGreaterThan(lockMeta);
    expect(firstWrite).toBeGreaterThan(lockProjects);
  });

  it("bumps the revision once, only when the list changed", () => {
    expect(sqlFor()).toMatch(
      /IF tree_rows > 0 THEN\n\s+INSERT INTO "ProjectTypeTaxonomyMeta"[\s\S]+"revision" = "ProjectTypeTaxonomyMeta"."revision" \+ 1/,
    );
  });

  it("refuses a bad migration name and content that would end the DO block", () => {
    expect(() => buildProjectTypeImportSql(content, "types")).toThrow(
      /migration folder name/,
    );
    expect(() =>
      buildProjectTypeImportSql(content, "20261201120000_too_early"),
    ).toThrow(/must sort after 20261216110000_project_types/);
    const hostile: ProjectTypeImport = {
      ...content,
      groups: [
        {
          ...content.groups[0]!,
          name: { ar: "سينما", en: "x$project_type_import$" },
        },
        ...content.groups.slice(1),
      ],
    };
    expect(() => sqlFor(hostile)).toThrow(/may not contain/);
  });
});

describe("projectTypeSeedFromImport", () => {
  it("is the file as a revision-0 view with the import's ids", () => {
    const seed = projectTypeSeedFromImport(content);
    expect(seed.revision).toBe(0);
    expect(seed.groups[0]).toMatchObject({ id: "ptg_film", slug: "film" });
    expect(seed.groups[0]!.types[0]).toEqual({
      id: "pt_feature_film",
      key: "FEATURE_FILM",
      label: { ar: "فيلم روائي طويل", en: "Feature film" },
      archived: false,
      legacyType: "FILM",
    });
  });
});

describe("committed project type imports", () => {
  it("each match the generator until shipped, then stay as shipped (`pnpm data:project-type-import-sql`)", () => {
    for (const { migration, raw } of committedImports()) {
      const committed = readFileSync(
        join(REPO_ROOT, projectTypeImportMigrationFile(migration)),
        "utf8",
      );
      const state = generatedMigrationState(migration, committed, () =>
        buildProjectTypeImportSql(parseProjectTypeImport(raw), migration),
      );
      expect({ migration, state }).toEqual({
        migration,
        state: expect.stringMatching(/^(fresh|frozen)$/),
      });
    }
  });

  it("agree with the shared seed and map (the latest import, else the provisional list)", () => {
    const latest = committedImports().at(-1);
    const expected = latest
      ? {
          groups: projectTypeSeedFromImport(parseProjectTypeImport(latest.raw))
            .groups,
          map: parseProjectTypeImport(latest.raw).legacyMap,
        }
      : {
          groups: PROVISIONAL_PROJECT_TYPE_SEED.groups,
          map: PROVISIONAL_LEGACY_PROJECT_TYPE_MAP,
        };
    expect(PROJECT_TYPE_TAXONOMY_SEED.groups).toEqual(expected.groups);
    expect(LEGACY_PROJECT_TYPE_MAP).toEqual(expected.map);
  });
});
