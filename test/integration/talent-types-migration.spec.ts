import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { Prisma, PrismaClient } from "@prisma/client";

import {
  disconnectTestPrisma,
  getTestPrisma,
} from "../helpers/database-test-helper";

// =============================================================================
// Round 4 set 3 (decisions 1 and 5) — migration 20261216100000 adds the four
// modeling kinds to TalentCategory, the prompt columns on TalentProfile, flags
// talents who held a voice skill round 3 archived for VOICE_ACTING_BACK, and
// un-archives those two skills with one revision bump.
// -----------------------------------------------------------------------------
// The migration already ran (global setup deploys every migration). This spec
// seeds the round-3 shapes and runs the SAME file again, statement by
// statement — the idempotency contract: re-running it must be safe.
// =============================================================================

const MIGRATION_SQL = readFileSync(
  join(
    __dirname,
    "../../prisma/migrations/20261216100000_r4s3_talent_types/migration.sql",
  ),
  "utf8",
);

/** The file's top-level statements: guarded DDL lines plus one DO block. */
function migrationStatements(sql: string): string[] {
  const ddl = sql.match(/^ALTER [^;]+;$/gm) ?? [];
  const blocks = sql.match(/^DO (\$\w+\$)[\s\S]*?\n\1;$/gm) ?? [];
  return [...ddl, ...blocks];
}

const VOICE_SKILLS = ["تعليق صوتي", "دبلجة"] as const;
const PHONE_PREFIX = "+2010779216";

type Category = Prisma.TalentProfileCreateInput["categories"];

describe("integration — talent types migration (round 4 set 3)", () => {
  let prisma: PrismaClient;

  async function cleanup(): Promise<void> {
    await prisma.talentProfile.deleteMany({
      where: { user: { phone: { startsWith: PHONE_PREFIX } } },
    });
    await prisma.user.deleteMany({
      where: { phone: { startsWith: PHONE_PREFIX } },
    });
  }

  async function makeTalent(
    suffix: string,
    data: Partial<Prisma.TalentProfileUncheckedCreateInput> & {
      categories?: Category;
    } = {},
  ) {
    const user = await prisma.user.create({
      data: { phone: `${PHONE_PREFIX}${suffix}`, role: "TALENT" },
    });
    return prisma.talentProfile.create({
      data: {
        userId: user.id,
        displayName: `Talent ${suffix}`,
        dob: new Date("1995-01-01T00:00:00.000Z"),
        gender: "FEMALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR"],
        languages: [],
        ...data,
      },
    });
  }

  async function runMigration(): Promise<void> {
    for (const statement of migrationStatements(MIGRATION_SQL)) {
      await prisma.$executeRawUnsafe(statement);
    }
  }

  const flaggedAt = async (id: string) =>
    (await prisma.talentProfile.findUniqueOrThrow({ where: { id } }))
      .voiceActingBackFlaggedAt;

  const revision = async () =>
    (await prisma.skillTaxonomyMeta.findUniqueOrThrow({ where: { id: 1 } }))
      .revision;

  const archiveVoiceSkills = () =>
    prisma.skill.updateMany({
      where: { value: { in: [...VOICE_SKILLS] } },
      data: { archivedAt: new Date("2026-11-25T11:00:00.000Z") },
    });

  beforeAll(() => {
    prisma = getTestPrisma();
  });

  beforeEach(cleanup);

  afterAll(async () => {
    await cleanup();
    // Leave the taxonomy as the migration does: voice skills live.
    await prisma.skill.updateMany({
      where: { value: { in: [...VOICE_SKILLS] } },
      data: { archivedAt: null },
    });
    await disconnectTestPrisma();
  });

  it("re-runs every statement of the file (nothing is skipped)", () => {
    const covered = migrationStatements(MIGRATION_SQL).join("\n");
    const rest = MIGRATION_SQL.replace(/^--.*$/gm, "")
      .split("\n")
      .filter((line) => line.trim() !== "" && !covered.includes(line))
      .map((line) => line.trim());
    expect(rest).toEqual([]);
    expect(migrationStatements(MIGRATION_SQL)).toHaveLength(6);
  });

  it("adds the four modeling kinds and the prompt columns", async () => {
    const values = await prisma.$queryRaw<Array<{ v: string }>>`
      SELECT unnest(enum_range(NULL::"TalentCategory"))::text AS v`;
    expect(values.map((r) => r.v)).toEqual(
      expect.arrayContaining([
        "FASHION_MODEL",
        "BEAUTY_MODEL",
        "FITNESS_MODEL",
        "PARTS_MODEL",
        "VOICE_OVER",
        "MODEL",
      ]),
    );
    const talent = await makeTalent("01", {
      categories: ["FASHION_MODEL", "PARTS_MODEL", "VOICE_OVER", "MODEL"],
    });
    expect(talent.categories).toEqual([
      "FASHION_MODEL",
      "PARTS_MODEL",
      "VOICE_OVER",
      "MODEL",
    ]);
    expect(talent.dismissedPrompts).toEqual([]);
    expect(talent.voiceActingBackFlaggedAt).toBeNull();
  });

  it("flags talents who held a voice skill in skills or skillsDetailed", async () => {
    const bySkills = await makeTalent("10", { skills: ["سباحة", "دبلجة"] });
    const byPicks = await makeTalent("11", {
      skillsDetailed: [{ skill: "تعليق صوتي" }, { skill: "غناء" }],
    });
    const leveled = await makeTalent("12", {
      skillsDetailed: [{ skill: "دبلجة", level: "محترف" }],
    });
    const other = await makeTalent("13", {
      skills: ["غناء"],
      skillsDetailed: [{ skill: "غناء" }],
    });
    // Malformed historical jsonb counts as holding nothing, never an error.
    const notArray = await makeTalent("14", { skillsDetailed: "oops" });
    const oddItems = await makeTalent("15", {
      skillsDetailed: [1, "دبلجة", null, { level: "x" }],
    });
    // Already holding VOICE_OVER: flagged all the same; the prompt itself
    // only shows while VOICE_OVER is missing.
    const hasVoice = await makeTalent("16", {
      categories: ["VOICE_OVER"],
      skills: ["تعليق صوتي"],
    });

    await runMigration();

    expect(await flaggedAt(bySkills.id)).toBeInstanceOf(Date);
    expect(await flaggedAt(byPicks.id)).toBeInstanceOf(Date);
    expect(await flaggedAt(leveled.id)).toBeInstanceOf(Date);
    expect(await flaggedAt(hasVoice.id)).toBeInstanceOf(Date);
    expect(await flaggedAt(other.id)).toBeNull();
    expect(await flaggedAt(notArray.id)).toBeNull();
    expect(await flaggedAt(oddItems.id)).toBeNull();
  });

  it("does not reverse the round-3 remap or touch categories", async () => {
    const remapped = await makeTalent("20", {
      categories: ["MODEL", "ACTOR"],
      skills: ["تعليق صوتي"],
    });
    await runMigration();
    const row = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: remapped.id },
    });
    expect(row.categories).toEqual(["MODEL", "ACTOR"]);
    expect(row.dismissedPrompts).toEqual([]);
  });

  it("keeps a flag it already set and a dismissal already stored", async () => {
    const at = new Date("2026-12-16T10:00:00.000Z");
    const talent = await makeTalent("30", {
      skills: ["دبلجة"],
      voiceActingBackFlaggedAt: at,
      dismissedPrompts: ["VOICE_ACTING_BACK"],
    });
    await runMigration();
    const row = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: talent.id },
    });
    expect(row.voiceActingBackFlaggedAt).toEqual(at);
    expect(row.dismissedPrompts).toEqual(["VOICE_ACTING_BACK"]);
  });

  it("un-archives the voice skills with one revision bump; a second run changes nothing", async () => {
    expect(
      await prisma.skill.count({ where: { value: { in: [...VOICE_SKILLS] } } }),
    ).toBe(VOICE_SKILLS.length);
    await archiveVoiceSkills();
    const archivedBefore = await prisma.skill.count({
      where: { archivedAt: { not: null } },
    });
    const before = await revision();

    await runMigration();

    const voice = await prisma.skill.findMany({
      where: { value: { in: [...VOICE_SKILLS] } },
    });
    expect(voice.map((s) => s.archivedAt)).toEqual([null, null]);
    expect(
      await prisma.skill.count({ where: { archivedAt: { not: null } } }),
    ).toBe(archivedBefore - VOICE_SKILLS.length);
    expect(await revision()).toBe(before + 1);

    await runMigration();
    expect(await revision()).toBe(before + 1);
  });

  it("is idempotent: a second run changes no talent", async () => {
    await makeTalent("40", { skills: ["تعليق صوتي"] });
    await makeTalent("41", { categories: ["MODEL"] });
    await runMigration();
    const snapshot = () =>
      prisma.talentProfile.findMany({
        where: { user: { phone: { startsWith: PHONE_PREFIX } } },
        orderBy: { id: "asc" },
      });
    const once = await snapshot();
    await runMigration();
    expect(await snapshot()).toEqual(once);
  });
});
