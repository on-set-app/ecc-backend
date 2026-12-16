import {
  buildSkillIndex,
  SKILL_LEVELS,
  SKILL_TAXONOMY_SEED,
  type SkillTaxonomyView,
} from "@shared";

import { ValidationError } from "../../common/errors/app-error";

import {
  findSkillPickIssues,
  heldSkillValues,
  resolveSkillPicks,
  SkillPickValidator,
  storedSkillPicks,
} from "./skill-picks";
import type { SkillTaxonomyService } from "./skill-taxonomy.service";

// The seed archives nothing since round 4 set 3 brought the voice skills
// back, so one skill is archived here to stand in for a retired one.
const ARCHIVED_VALUE = "تعليق صوتي";
const index = buildSkillIndex({
  ...SKILL_TAXONOMY_SEED,
  groups: SKILL_TAXONOMY_SEED.groups.map((g) => ({
    ...g,
    sections: g.sections.map((s) => ({
      ...s,
      skills: s.skills.map((k) =>
        k.value === ARCHIVED_VALUE ? { ...k, archived: true } : k,
      ),
    })),
  })),
});
const entries = [...index.values()];
const leveled = entries.find((e) => e.levels === "PRO" && !e.archived)!;
const plain = entries.find((e) => e.levels === null && !e.archived)!;
const archived = entries.find((e) => e.archived)!;
const PRO_TOP = SKILL_LEVELS.PRO.ar[2]!;
const LANG_TOP = SKILL_LEVELS.LANG.ar[2]!;
const NONE: ReadonlySet<string> = new Set();

describe("findSkillPickIssues", () => {
  it("accepts known active skills with levels on their scale", () => {
    expect(
      findSkillPickIssues(
        [{ skill: leveled.value, level: PRO_TOP }, { skill: plain.value }],
        index,
        NONE,
      ),
    ).toEqual([]);
  });

  it("refuses an unknown skill unless the talent already holds it (legacy bucket)", () => {
    const picks = [{ skill: "رقص" }];
    expect(findSkillPickIssues(picks, index, NONE)).toEqual([
      {
        code: "custom",
        path: ["skillsDetailed", 0, "skill"],
        message: "unknown skill رقص",
      },
    ]);
    expect(findSkillPickIssues(picks, index, new Set(["رقص"]))).toEqual([]);
  });

  it("refuses a NEW pick of an archived skill but keeps one already held", () => {
    const picks = [{ skill: archived.value }];
    expect(findSkillPickIssues(picks, index, NONE)).toEqual([
      {
        code: "custom",
        path: ["skillsDetailed", 0, "skill"],
        message: `skill ${archived.value} is no longer offered`,
      },
    ]);
    expect(
      findSkillPickIssues(picks, index, new Set([archived.value])),
    ).toEqual([]);
  });

  it("refuses a level off the skill's scale, or on a skill without one", () => {
    expect(
      findSkillPickIssues(
        [
          { skill: leveled.value, level: LANG_TOP },
          { skill: plain.value, level: PRO_TOP },
          { skill: "رقص", level: PRO_TOP },
        ],
        index,
        new Set(["رقص"]),
      ).map((issue) => [issue.path.join("."), issue.message]),
    ).toEqual([
      ["skillsDetailed.0.level", "level is not part of the PRO scale"],
      [
        "skillsDetailed.1.level",
        "this skill does not take a proficiency level",
      ],
      [
        "skillsDetailed.2.level",
        "this skill does not take a proficiency level",
      ],
    ]);
  });

  it("follows the live taxonomy, not the seed", () => {
    const renamed: SkillTaxonomyView = {
      ...SKILL_TAXONOMY_SEED,
      groups: SKILL_TAXONOMY_SEED.groups.map((g) => ({
        ...g,
        archived: g.slug === "sport",
      })),
    };
    const live = buildSkillIndex(renamed);
    const sport = [...live.values()].find((e) => e.groupSlug === "sport")!;
    expect(
      findSkillPickIssues([{ skill: sport.value }], live, NONE),
    ).toHaveLength(1);
  });
});

// Round 4 set 3: the seed with drive on LICENCE and work on BACKGROUND.
const scaled: SkillTaxonomyView = {
  ...SKILL_TAXONOMY_SEED,
  groups: SKILL_TAXONOMY_SEED.groups.map((g) => ({
    ...g,
    sections: g.sections.map((section) => ({
      ...section,
      levels:
        g.slug === "drive"
          ? "LICENCE"
          : g.slug === "work"
            ? "BACKGROUND"
            : section.levels,
    })),
  })),
};
const scaledIndex = buildSkillIndex(scaled);
const scaledEntries = [...scaledIndex.values()].filter((e) => !e.archived);
const licence = scaledEntries.find((e) => e.levels === "LICENCE")!;
const background = scaledEntries.find((e) => e.levels === "BACKGROUND")!;
const lang = scaledEntries.find((e) => e.levels === "LANG")!;
const LICENSED = SKILL_LEVELS.LICENCE.ar[1]!;
const QUALIFIED = SKILL_LEVELS.BACKGROUND.ar[2]!;

describe("findSkillPickIssues — new scales and null levels", () => {
  it("checks levels on the new scales like any other", () => {
    expect(
      findSkillPickIssues(
        [
          { skill: licence.value, level: LICENSED },
          { skill: background.value, level: QUALIFIED },
          { skill: background.value, level: LICENSED },
        ],
        scaledIndex,
        NONE,
      ).map((issue) => [issue.path.join("."), issue.message]),
    ).toEqual([
      ["skillsDetailed.2.level", "level is not part of the BACKGROUND scale"],
    ]);
  });

  it("takes a null level on any skill, leveled or not", () => {
    expect(
      findSkillPickIssues(
        [
          { skill: leveled.value, level: null },
          { skill: plain.value, level: null },
          { skill: "رقص", level: null },
        ],
        index,
        new Set(["رقص"]),
      ),
    ).toEqual([]);
  });
});

describe("resolveSkillPicks", () => {
  const stored = [
    { skill: licence.value, level: LICENSED },
    { skill: background.value, level: QUALIFIED },
    { skill: lang.value, level: LANG_TOP },
  ];

  it("stores a given level as sent and a null level as none", () => {
    expect(
      resolveSkillPicks(
        [
          { skill: licence.value, level: SKILL_LEVELS.LICENCE.ar[2]! },
          { skill: background.value, level: null },
          { skill: lang.value, level: null },
        ],
        scaledIndex,
        stored,
      ),
    ).toStrictEqual([
      { skill: licence.value, level: SKILL_LEVELS.LICENCE.ar[2]! },
      { skill: background.value },
      { skill: lang.value },
    ]);
  });

  it("keeps the stored level of an absent one on BACKGROUND / LICENCE only", () => {
    expect(
      resolveSkillPicks(
        [
          { skill: lang.value },
          { skill: licence.value },
          { skill: background.value },
        ],
        scaledIndex,
        stored,
      ),
    ).toStrictEqual([
      { skill: lang.value },
      { skill: licence.value, level: LICENSED },
      { skill: background.value, level: QUALIFIED },
    ]);
  });

  it("keeps nothing that is not stored or no longer on the scale", () => {
    expect(
      resolveSkillPicks(
        [{ skill: licence.value }, { skill: background.value }],
        scaledIndex,
        [{ skill: licence.value, level: QUALIFIED }],
      ),
    ).toStrictEqual([{ skill: licence.value }, { skill: background.value }]);
  });
});

describe("stored picks", () => {
  it("parses skillsDetailed tolerantly and counts both columns as held", () => {
    const profile = {
      skills: ["رقص"],
      skillsDetailed: [{ skill: "سباحة", level: "هوبي" }],
    };
    expect(storedSkillPicks(profile)).toEqual([
      { skill: "سباحة", level: "هوبي" },
    ]);
    expect(heldSkillValues(profile)).toEqual(["رقص", "سباحة"]);
    expect(storedSkillPicks({ skills: [], skillsDetailed: {} })).toEqual([]);
    expect(heldSkillValues({ skills: ["x"], skillsDetailed: "bad" })).toEqual([
      "x",
    ]);
  });
});

describe("SkillPickValidator", () => {
  const validator = new SkillPickValidator({
    index: async () => index,
  } as unknown as SkillTaxonomyService);
  const scaledValidator = new SkillPickValidator({
    index: async () => scaledIndex,
  } as unknown as SkillTaxonomyService);

  it("throws a 400 naming the first bad field and listing every issue", async () => {
    const error = await validator
      .resolve([{ skill: plain.value }, { skill: "مجهول" }], null)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).status).toBe(400);
    expect((error as ValidationError).message).toBe("unknown skill مجهول");
    expect((error as ValidationError).params).toMatchObject({
      field: "skillsDetailed.1.skill",
      issues: [{ path: ["skillsDetailed", 1, "skill"] }],
    });
  });

  it("returns the picks to store for valid input", async () => {
    await expect(
      validator.resolve([{ skill: plain.value, level: null }], null),
    ).resolves.toStrictEqual([{ skill: plain.value }]);
  });

  it("lets a talent keep what they hold, and keeps omitted new-scale levels", async () => {
    const current = {
      skills: ["رقص"],
      skillsDetailed: [{ skill: licence.value, level: LICENSED }],
    };
    await expect(
      scaledValidator.resolve(
        [{ skill: "رقص" }, { skill: licence.value }],
        current,
      ),
    ).resolves.toStrictEqual([
      { skill: "رقص" },
      { skill: licence.value, level: LICENSED },
    ]);
    await expect(
      scaledValidator.resolve([{ skill: "رقص" }], null),
    ).rejects.toBeInstanceOf(ValidationError);
  });
});
