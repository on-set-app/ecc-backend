import { SkillPick, SkillPickInput, SkillsDetailedInput } from "../dto/talent";

import { SKILL_LEVELS } from "./skills";
import {
  SKILL_LEVEL_SCALES,
  SKILL_LEVEL_SCALES_KEPT_WHEN_OMITTED,
  SKILL_TAXONOMY_SEED,
  SkillLevelScaleValues,
  SkillTaxonomyView,
} from "./skill-taxonomy";

// Arabic short vowels, tanween, shadda, sukun and the dagger alif.
const ARABIC_DIACRITICS = /[ً-ٰٟ]/;

describe("skill level scales (round 4 set 3, B2)", () => {
  it("names four scales, the two new ones last", () => {
    expect(SkillLevelScaleValues).toEqual([
      "LANG",
      "PRO",
      "BACKGROUND",
      "LICENCE",
    ]);
  });

  it("stores the new levels as the agreed Arabic, without diacritics", () => {
    expect(SKILL_LEVELS.BACKGROUND).toEqual({
      ar: ["على دراية", "اشتغلت فيه", "مؤهل"],
      en: ["Familiar", "Worked in it", "Qualified"],
    });
    expect(SKILL_LEVELS.LICENCE).toEqual({
      ar: ["بتعلم", "معايا رخصة", "محترف"],
      en: ["Learner", "Licensed", "Professional"],
    });
    for (const scale of SkillLevelScaleValues) {
      for (const value of SKILL_LEVELS[scale].ar) {
        expect(value).not.toMatch(ARABIC_DIACRITICS);
      }
    }
  });

  it("keeps the LANG and PRO stored values exactly as before", () => {
    expect(SKILL_LEVELS.LANG.ar).toEqual(["مبتدئ", "متوسط", "بطلاقة"]);
    expect(SKILL_LEVELS.PRO.ar).toEqual(["هوبي", "متقدم", "احترافي"]);
  });

  it("never reuses a stored level value across scales", () => {
    const all = SkillLevelScaleValues.flatMap((s) => SKILL_LEVELS[s].ar);
    expect(new Set(all).size).toBe(all.length);
  });

  it("lists every scale as data, lowest → highest, value = stored Arabic", () => {
    expect(SKILL_LEVEL_SCALES.map((scale) => scale.key)).toEqual([
      ...SkillLevelScaleValues,
    ]);
    expect(SKILL_LEVEL_SCALES[2]).toEqual({
      key: "BACKGROUND",
      levels: [
        { value: "على دراية", label: { ar: "على دراية", en: "Familiar" } },
        {
          value: "اشتغلت فيه",
          label: { ar: "اشتغلت فيه", en: "Worked in it" },
        },
        { value: "مؤهل", label: { ar: "مؤهل", en: "Qualified" } },
      ],
    });
    for (const scale of SKILL_LEVEL_SCALES) {
      expect(scale.levels.map((level) => level.value)).toEqual(
        SKILL_LEVELS[scale.key].ar,
      );
      expect(scale.levels.map((level) => level.label.en)).toEqual(
        SKILL_LEVELS[scale.key].en,
      );
    }
  });

  it("keeps an omitted level only on the two new scales", () => {
    expect(SKILL_LEVEL_SCALES_KEPT_WHEN_OMITTED).toEqual([
      "BACKGROUND",
      "LICENCE",
    ]);
  });

  it("puts levelScales on the taxonomy view (the bundled seed included)", () => {
    expect(SKILL_TAXONOMY_SEED.levelScales).toEqual(SKILL_LEVEL_SCALES);
    expect(SkillTaxonomyView.parse(SKILL_TAXONOMY_SEED).levelScales).toEqual(
      SKILL_LEVEL_SCALES,
    );
    expect(() =>
      SkillTaxonomyView.parse({
        ...SKILL_TAXONOMY_SEED,
        levelScales: [{ key: "NOPE", levels: [] }],
      }),
    ).toThrow();
  });

  it("accepts sections on the new scales", () => {
    const [group] = SKILL_TAXONOMY_SEED.groups;
    const view = {
      ...SKILL_TAXONOMY_SEED,
      groups: [
        {
          ...group!,
          sections: [
            { ...group!.sections[0]!, levels: "BACKGROUND" },
            { ...group!.sections[0]!, id: "s_licence", levels: "LICENCE" },
          ],
        },
      ],
    };
    expect(
      SkillTaxonomyView.parse(view).groups[0]!.sections.map((s) => s.levels),
    ).toEqual(["BACKGROUND", "LICENCE"]);
  });
});

describe("SkillPickInput — level null / absent (round 4 set 3)", () => {
  it("accepts a level, null (clear it) or no level at all", () => {
    expect(
      SkillsDetailedInput.parse([
        { skill: "سباحة", level: "هوبي" },
        { skill: "عود", level: null },
        { skill: "طبخ" },
      ]),
    ).toEqual([
      { skill: "سباحة", level: "هوبي" },
      { skill: "عود", level: null },
      { skill: "طبخ" },
    ]);
    expect(SkillPickInput.parse({ skill: "طبخ", level: null }).level).toBe(
      null,
    );
    expect(() => SkillPickInput.parse({ skill: "طبخ", level: "" })).toThrow();
  });

  it("still refuses duplicate skills", () => {
    expect(() =>
      SkillsDetailedInput.parse([
        { skill: "عود", level: null },
        { skill: "عود" },
      ]),
    ).toThrow();
  });

  it("keeps the stored / view shape free of null levels", () => {
    expect(SkillPick.safeParse({ skill: "عود", level: null }).success).toBe(
      false,
    );
    expect(SkillPick.parse({ skill: "عود" })).toEqual({ skill: "عود" });
  });
});
