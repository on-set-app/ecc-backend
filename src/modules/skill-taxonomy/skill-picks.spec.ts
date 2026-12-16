import {
  buildSkillIndex,
  SKILL_LEVELS,
  SKILL_TAXONOMY_SEED,
  type SkillTaxonomyView,
} from "@shared";

import { ValidationError } from "../../common/errors/app-error";

import { findSkillPickIssues, SkillPickValidator } from "./skill-picks";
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

describe("SkillPickValidator", () => {
  const validator = new SkillPickValidator({
    index: async () => index,
  } as unknown as SkillTaxonomyService);

  it("throws a 400 naming the first bad field and listing every issue", async () => {
    const error = await validator
      .assertValid([{ skill: plain.value }, { skill: "مجهول" }], [])
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).status).toBe(400);
    expect((error as ValidationError).message).toBe("unknown skill مجهول");
    expect((error as ValidationError).params).toMatchObject({
      field: "skillsDetailed.1.skill",
      issues: [{ path: ["skillsDetailed", 1, "skill"] }],
    });
  });

  it("passes valid picks", async () => {
    await expect(
      validator.assertValid([{ skill: plain.value }], []),
    ).resolves.toBeUndefined();
  });
});
