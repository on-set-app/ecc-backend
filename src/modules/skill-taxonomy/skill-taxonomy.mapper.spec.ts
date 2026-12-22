import { SKILL_LEVEL_SCALES, SkillTaxonomyView } from "@shared";

import { toSkillTaxonomyView } from "./skill-taxonomy.mapper";
import type { SkillGroupTreeRow } from "./skill-taxonomy.repository";

const T = new Date("2026-11-25T10:00:00.000Z");

function group(overrides: Partial<SkillGroupTreeRow> = {}): SkillGroupTreeRow {
  return {
    id: "g1",
    slug: "perform",
    icon: "theatermasks",
    nameAr: "أداء",
    nameEn: "Performance",
    audience: "ALL",
    position: 0,
    archivedAt: null,
    createdAt: T,
    updatedAt: T,
    sections: [
      {
        id: "s1",
        groupId: "g1",
        titleAr: null,
        titleEn: null,
        levels: null,
        position: 0,
        createdAt: T,
        updatedAt: T,
        skills: [
          {
            id: "k1",
            value: "بكاء عند الطلب",
            labelAr: "بكاء مع الإشارة",
            labelEn: "Crying on cue",
            sectionId: "s1",
            position: 0,
            warn: false,
            hideForKids: true,
            archivedAt: T,
            createdAt: T,
            updatedAt: T,
          },
        ],
      },
      {
        id: "s2",
        groupId: "g1",
        titleAr: "لغات",
        titleEn: "Languages",
        levels: "LANG",
        position: 1,
        createdAt: T,
        updatedAt: T,
        skills: [],
      },
    ],
    ...overrides,
  };
}

describe("toSkillTaxonomyView", () => {
  it("maps rows to the wire view, keeping order and flagging archived nodes", () => {
    const view = toSkillTaxonomyView(7, [
      group(),
      group({
        id: "g2",
        slug: "kids",
        audience: "KIDS",
        archivedAt: T,
        sections: [],
      }),
    ]);

    expect(SkillTaxonomyView.parse(view)).toEqual(view);
    expect(view.revision).toBe(7);
    expect(view.groups.map((g) => [g.slug, g.archived, g.audience])).toEqual([
      ["perform", false, "ALL"],
      ["kids", true, "KIDS"],
    ]);
    const [untitled, titled] = view.groups[0]!.sections;
    expect(untitled!.title).toBeNull();
    expect(titled!.title).toEqual({ ar: "لغات", en: "Languages" });
    expect(titled!.levels).toBe("LANG");
    expect(untitled!.skills[0]).toEqual({
      id: "k1",
      value: "بكاء عند الطلب",
      label: { ar: "بكاء مع الإشارة", en: "Crying on cue" },
      warn: false,
      hideForKids: true,
      archived: true,
    });
  });

  it("lists every level scale, and maps sections on the new scales", () => {
    const row = group();
    row.sections[0] = { ...row.sections[0]!, levels: "BACKGROUND" };
    row.sections[1] = { ...row.sections[1]!, levels: "LICENCE" };
    const view = toSkillTaxonomyView(3, [row]);

    expect(view.levelScales).toEqual(SKILL_LEVEL_SCALES);
    expect(view.levelScales.map((scale) => scale.key)).toEqual([
      "LANG",
      "PRO",
      "BACKGROUND",
      "LICENCE",
      // UX phase B3a.
      "STUNT",
      "ACCENT",
    ]);
    expect(view.groups[0]!.sections.map((s) => s.levels)).toEqual([
      "BACKGROUND",
      "LICENCE",
    ]);
    expect(SkillTaxonomyView.parse(view)).toEqual(view);
  });

  it("reads a half-filled title as untitled", () => {
    const row = group();
    row.sections[0] = { ...row.sections[0]!, titleAr: "عنوان", titleEn: null };
    expect(
      toSkillTaxonomyView(1, [row]).groups[0]!.sections[0]!.title,
    ).toBeNull();
  });
});
