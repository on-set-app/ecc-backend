import { SkillPick, SkillPickInput, SkillsDetailedInput } from "../dto/talent";

import {
  SKILL_LEVELS,
  type SkillLevelScale,
  skillLevelRank,
  skillLevelsAccepted,
  skillLevelsAtLeast,
} from "./skills";
import {
  SKILL_LEVEL_SCALES,
  SKILL_LEVEL_SCALES_KEPT_WHEN_OMITTED,
  SKILL_TAXONOMY_SEED,
  SkillLevelScaleValues,
  SkillTaxonomyView,
} from "./skill-taxonomy";

// Arabic short vowels, tanween, shadda, sukun and the dagger alif.
const ARABIC_DIACRITICS = /[ً-ٰٟ]/;

describe("skill level scales (round 4 set 3, B2; UX phase B3a)", () => {
  it("names six scales, the newest last", () => {
    expect(SkillLevelScaleValues).toEqual([
      "LANG",
      "PRO",
      "BACKGROUND",
      "LICENCE",
      "STUNT",
      "ACCENT",
    ]);
  });

  it("stores the levels as the agreed Arabic, without diacritics", () => {
    expect(SKILL_LEVELS.BACKGROUND).toEqual({
      ar: ["على دراية", "اشتغلت فيه", "مؤهل"],
      en: ["Familiarity", "Work experience", "Qualified"],
    });
    expect(SKILL_LEVELS.LICENCE).toEqual({
      ar: ["من غير رخصة", "رخصة منتهية", "معايا رخصة"],
      en: ["None", "Expired", "Valid"],
    });
    expect(SKILL_LEVELS.STUNT).toEqual({
      ar: ["من غير تأهيل", "تحت التدريب", "معتمد"],
      en: ["None", "Training", "Qualified"],
    });
    expect(SKILL_LEVELS.ACCENT).toEqual({
      ar: ["بتمرن", "جاهز للأداء"],
      en: ["In training", "Performance-ready"],
    });
    for (const scale of SkillLevelScaleValues) {
      for (const value of skillLevelsAccepted(scale)) {
        expect(value).not.toMatch(ARABIC_DIACRITICS);
      }
    }
  });

  it("still accepts every level value stored before UX phase B3a", () => {
    const before = {
      LANG: ["مبتدئ", "متوسط", "بطلاقة"],
      PRO: ["هوبي", "متقدم", "احترافي"],
      BACKGROUND: ["على دراية", "اشتغلت فيه", "مؤهل"],
      LICENCE: ["بتعلم", "معايا رخصة", "محترف"],
    } as const;
    for (const [scale, values] of Object.entries(before)) {
      expect(skillLevelsAccepted(scale as SkillLevelScale)).toEqual(
        expect.arrayContaining([...values]),
      );
    }
    expect(SKILL_LEVELS.LANG.ar.slice(0, 3)).toEqual(before.LANG);
  });

  it("never reuses a stored level value across scales, legacy levels included", () => {
    const all = SkillLevelScaleValues.flatMap((s) => skillLevelsAccepted(s));
    expect(new Set(all).size).toBe(all.length);
  });

  it("lists every scale as data, lowest → highest, value = stored Arabic", () => {
    expect(SKILL_LEVEL_SCALES.map((scale) => scale.key)).toEqual([
      ...SkillLevelScaleValues,
    ]);
    expect(SKILL_LEVEL_SCALES[2]).toEqual({
      key: "BACKGROUND",
      levels: [
        { value: "على دراية", label: { ar: "على دراية", en: "Familiarity" } },
        {
          value: "اشتغلت فيه",
          label: { ar: "اشتغلت فيه", en: "Work experience" },
        },
        { value: "مؤهل", label: { ar: "مؤهل", en: "Qualified" } },
      ],
      legacyLevels: [],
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

  it("lists a scale's legacy levels apart, with the rung each ranks as", () => {
    const pro = SKILL_LEVEL_SCALES.find((scale) => scale.key === "PRO")!;
    expect(pro.legacyLevels).toEqual([
      {
        value: "هوبي",
        label: { ar: "هوبي", en: "Hobby" },
        rankAs: "خبرة بسيطة",
      },
      {
        value: "احترافي",
        label: { ar: "احترافي", en: "Professional" },
        rankAs: "متقدم",
      },
    ]);
    for (const scale of SKILL_LEVEL_SCALES) {
      for (const legacy of scale.legacyLevels ?? []) {
        expect(SKILL_LEVELS[scale.key].ar).toContain(legacy.rankAs);
        expect(SKILL_LEVELS[scale.key].ar).not.toContain(legacy.value);
      }
    }
  });

  it("keeps an omitted level only on the scales no older build knows", () => {
    expect(SKILL_LEVEL_SCALES_KEPT_WHEN_OMITTED).toEqual([
      "BACKGROUND",
      "LICENCE",
      "STUNT",
      "ACCENT",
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

// UX phase B3a: legacy levels rank as a current rung; filters and role
// criteria mean "at least".
describe("skill level ranks (UX phase B3a)", () => {
  it("ranks a rung by its place on the ladder", () => {
    expect(skillLevelRank("LANG", "مبتدئ")).toBe(0);
    expect(skillLevelRank("LANG", "لغة أم")).toBe(3);
    expect(skillLevelRank("PRO", "متقدم")).toBe(2);
  });

  it("ranks a legacy level as its rung, on its own scale only", () => {
    expect(skillLevelRank("PRO", "هوبي")).toBe(0);
    expect(skillLevelRank("PRO", "احترافي")).toBe(2);
    expect(skillLevelRank("LICENCE", "بتعلم")).toBe(0);
    expect(skillLevelRank("LICENCE", "محترف")).toBe(2);
    expect(skillLevelRank("LANG", "هوبي")).toBeNull();
  });

  it("ranks a value from another scale, or no scale, as null", () => {
    expect(skillLevelRank("LANG", "مؤهل")).toBeNull();
    expect(skillLevelRank("LANG", "nope")).toBeNull();
    expect(skillLevelRank("LANG", "constructor")).toBeNull();
    expect(skillLevelRank("PRO", "toString")).toBeNull();
  });

  it("lists the stored levels at least as high as a rung, legacy included", () => {
    expect(skillLevelsAtLeast("PRO", "خبرة بسيطة")).toEqual([
      "خبرة بسيطة",
      "خبرة متوسطة",
      "متقدم",
      "هوبي",
      "احترافي",
    ]);
    expect(skillLevelsAtLeast("PRO", "خبرة متوسطة")).toEqual([
      "خبرة متوسطة",
      "متقدم",
      "احترافي",
    ]);
    expect(skillLevelsAtLeast("LICENCE", "معايا رخصة")).toEqual([
      "معايا رخصة",
      "محترف",
    ]);
    expect(skillLevelsAtLeast("LANG", "لغة أم")).toEqual(["لغة أم"]);
  });

  it("lists nothing for a minimum that is not a rung of the scale", () => {
    expect(skillLevelsAtLeast("PRO", "هوبي")).toEqual([]);
    expect(skillLevelsAtLeast("PRO", "بطلاقة")).toEqual([]);
  });
});
