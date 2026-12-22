import {
  allowedLevels,
  findDuplicateGroup,
  findDuplicateSkill,
  isSameChildSet,
  slugFromName,
  uniqueSlug,
} from "./skill-taxonomy.rules";

const ARCHIVED = new Date("2026-11-25T10:00:00.000Z");

const SKILLS = [
  {
    id: "k1",
    value: "سباحة",
    labelAr: "سباحة",
    labelEn: "Swimming",
    archivedAt: null,
  },
  {
    id: "k2",
    value: "تعليق صوتي",
    labelAr: "تعليق صوتي",
    labelEn: "Voice over",
    archivedAt: ARCHIVED,
  },
  {
    id: "k3",
    value: "Stunts",
    labelAr: "مشاهد أكشن خطرة",
    labelEn: "Stunts",
    archivedAt: null,
  },
];

describe("findDuplicateSkill", () => {
  it("catches a clash with any stored value, archived skills included", () => {
    expect(
      findDuplicateSkill({ ar: "  تعليق   صوتي ", en: "VO" }, SKILLS),
    ).toBe("k2");
    expect(findDuplicateSkill({ ar: "stunts", en: "Daredevil" }, SKILLS)).toBe(
      "k3",
    );
  });

  it("catches a clash with an active label in either language", () => {
    expect(findDuplicateSkill({ ar: "عوم", en: "swimming" }, SKILLS)).toBe(
      "k1",
    );
    expect(
      findDuplicateSkill({ ar: "مشاهد أكشن خطرة", en: "Action" }, SKILLS),
    ).toBe("k3");
  });

  it("ignores the labels of archived skills and the skill being edited", () => {
    expect(
      findDuplicateSkill({ ar: "دبلجة", en: "Voice over" }, SKILLS),
    ).toBeNull();
    expect(
      findDuplicateSkill({ ar: "سباحة", en: "Swim" }, SKILLS, "k1"),
    ).toBeNull();
  });
});

describe("findDuplicateGroup", () => {
  const groups = [
    { id: "g1", nameAr: "رياضة", nameEn: "Sport" },
    { id: "g2", nameAr: "موسيقى", nameEn: "Music" },
  ];

  it("compares both names case- and space-insensitively", () => {
    expect(findDuplicateGroup({ ar: "جديد", en: " SPORT " }, groups)).toBe(
      "g1",
    );
    expect(findDuplicateGroup({ ar: "موسيقى", en: "Tunes" }, groups)).toBe(
      "g2",
    );
    expect(
      findDuplicateGroup({ ar: "رياضة", en: "Sport" }, groups, "g1"),
    ).toBeNull();
  });
});

describe("slugs", () => {
  it("derives a stable ascii key from the English name", () => {
    expect(slugFromName("Arts & Crafts")).toBe("arts-crafts");
    expect(slugFromName("  Café   Skills!! ")).toBe("cafe-skills");
    expect(slugFromName("مهارات")).toBe("group");
    expect(slugFromName("x".repeat(80))).toHaveLength(40);
  });

  it("suffixes a taken slug", () => {
    expect(uniqueSlug("sport", new Set(["perform"]))).toBe("sport");
    expect(uniqueSlug("sport", new Set(["sport", "sport-2"]))).toBe("sport-3");
  });
});

describe("isSameChildSet", () => {
  it("is true only for exactly the current children, in any order", () => {
    expect(isSameChildSet(["b", "a"], ["a", "b"])).toBe(true);
    expect(isSameChildSet(["a"], ["a", "b"])).toBe(false);
    expect(isSameChildSet(["a", "c"], ["a", "b"])).toBe(false);
    expect(isSameChildSet(["a", "b", "c"], ["a", "b"])).toBe(false);
  });
});

describe("allowedLevels", () => {
  it("lists the stored (Arabic) levels of a scale, none for no scale", () => {
    expect(allowedLevels("LANG")).toEqual([
      "مبتدئ",
      "متوسط",
      "بطلاقة",
      "لغة أم",
    ]);
    expect(allowedLevels(null)).toEqual([]);
  });

  // UX phase B3a: a level that left the ladder stays valid on its scale, so
  // a section's scale change never strips it from a pick on the same scale.
  it("keeps a scale's legacy levels allowed, after its rungs", () => {
    expect(allowedLevels("PRO")).toEqual([
      "خبرة بسيطة",
      "خبرة متوسطة",
      "متقدم",
      "هوبي",
      "احترافي",
    ]);
    expect(allowedLevels("LICENCE")).toEqual([
      "من غير رخصة",
      "رخصة منتهية",
      "معايا رخصة",
      "بتعلم",
      "محترف",
    ]);
    expect(allowedLevels("STUNT")).toEqual([
      "من غير تأهيل",
      "تحت التدريب",
      "معتمد",
    ]);
  });
});
