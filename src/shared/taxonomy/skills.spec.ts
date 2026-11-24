import { DialectValues } from "../enums";

import {
  ALL_SKILL_VALUES,
  isKnownSkill,
  LEGACY_DIALECT_SKILL_VALUES,
  SKILL_GROUPS,
  skillLabel,
  skillMeta,
  type SkillGroup,
} from "./skills";

// =============================================================================
// Production round 2 (decision 12) — the dialect "skills" the talk group used
// to list are dialects now. Migration 20261124121100 moves stored picks with
// exactly this map; the integration spec dialect-skill-migration.spec.ts runs
// the real SQL against seeded rows and checks it agrees with this table.
// =============================================================================

describe("LEGACY_DIALECT_SKILL_VALUES", () => {
  it("maps each legacy dialect skill to its dialect", () => {
    expect(LEGACY_DIALECT_SKILL_VALUES).toEqual({
      صعيدي: "SAIDI",
      إسكندراني: "ALEXANDRIAN",
      بورسعيدي: "CANAL",
      نوبي: "NUBIAN",
      بدوي: "BEDOUIN",
      خليجي: "KHALEEJI",
      شامي: "LEVANTINE",
      مغربي: "MAGHREBI",
      "عربي فصحى سليم": "MSA",
    });
  });

  it("only targets dialects the enum knows", () => {
    for (const dialect of Object.values(LEGACY_DIALECT_SKILL_VALUES)) {
      expect(DialectValues).toContain(dialect);
    }
  });
});

// =============================================================================
// Production round 2 (decision 13) — the taxonomy review. The Arabic `value`
// is what is stored, so the one rule that cannot bend is that no value that
// existed before this round disappears or changes — except the nine dialect
// values, which moved to the dialects field (decision 12).
// =============================================================================

/** Every value the taxonomy carried before round 2 (main 4ab2c93), minus dialects. */
const ROUND_1_VALUES = [
  "سيارة أوتوماتيك",
  "سيارة مانيوال",
  "موتوسيكل",
  "دراجة",
  "توك توك",
  "معدات ثقيلة",
  "إنجليزي",
  "فرنساوي",
  "ألماني",
  "إيطالي",
  "إسباني",
  "تركي",
  "تعليق صوتي",
  "دبلجة",
  "إنشاد",
  "غناء",
  "رقص شرقي",
  "هيب هوب",
  "رقص شعبي وفلكلور",
  "باليه",
  "سالسا",
  "تانجو",
  "جمباز",
  "أكروبات",
  "باركور",
  "مايم",
  "جيم",
  "جري",
  "تنس",
  "سلة",
  "كرة يد",
  "كورة قدم",
  "سباحة",
  "غطس",
  "سيرفينج",
  "جيت سكي",
  "بوكس",
  "كاراتيه",
  "تايكوندو",
  "مبارزة",
  "جودو",
  "ركوب خيل",
  "تسلق",
  "Stunts",
  "جيتار",
  "بيانو",
  "عود",
  "كمان",
  "طبلة",
  "درامز",
  "ناي",
  "أكورديون",
  "بيت بوكس",
  "طبخ",
  "حلاقة",
  "خياطة",
  "نجارة",
  "ميكانيكا",
  "كهرباء",
  "تمريض",
  "مكياج",
  "تدريب رياضي",
  "لغة إشارة",
  "التعامل مع حيوانات",
  "طيران درون",
  "إلقاء شعر",
  "تمثيل مسرح مدرسي",
  "حفظ قرآن",
  "لغة أجنبية من المدرسة",
];

function group(id: string): SkillGroup {
  const found = SKILL_GROUPS.find((g) => g.id === id);
  if (!found) throw new Error(`no group ${id}`);
  return found;
}

function values(g: SkillGroup): string[] {
  return g.subs.flatMap((sub) => sub.items.map((item) => item.value));
}

describe("SKILL_GROUPS (decision 13)", () => {
  it("orders the groups Performance first, School last", () => {
    expect(SKILL_GROUPS.map((g) => g.id)).toEqual([
      "perform",
      "talk",
      "move",
      "sport",
      "music",
      "drive",
      "work",
      "school",
    ]);
  });

  it("never drops or rewrites a stored value", () => {
    for (const value of ROUND_1_VALUES) {
      expect(ALL_SKILL_VALUES).toContain(value);
    }
  });

  it("no longer lists the dialects as skills", () => {
    for (const value of Object.keys(LEGACY_DIALECT_SKILL_VALUES)) {
      expect(isKnownSkill(value)).toBe(false);
    }
    const titles = group("talk").subs.map((sub) => sub.title?.en);
    expect(titles).toEqual(["Foreign languages", "Voice skills"]);
  });

  it("holds each value once", () => {
    expect(new Set(ALL_SKILL_VALUES).size).toBe(ALL_SKILL_VALUES.length);
  });

  it("counts 108 skills: 78 before, 9 dialects out, 39 added", () => {
    expect(ALL_SKILL_VALUES).toHaveLength(108);
    expect(
      Object.fromEntries(SKILL_GROUPS.map((g) => [g.id, values(g).length])),
    ).toEqual({
      perform: 10,
      talk: 14,
      move: 14,
      sport: 27,
      music: 14,
      drive: 9,
      work: 16,
      school: 4,
    });
  });

  it("adds the Performance group with professional levels", () => {
    const perform = group("perform");
    expect(perform.icon).toBe("🎭");
    expect(perform.name).toEqual({ ar: "الأداء", en: "Performance" });
    expect(values(perform)).toEqual([
      "ارتجال",
      "بكاء عند الطلب",
      "ستاند أب كوميدي",
      "قتال مسرحي",
      "تقديم برامج",
      "موديلنج وعروض أزياء",
      "ألعاب خفة",
      "جاجلينج",
      "تحريك عرائس",
      "تقليد أصوات وشخصيات",
    ]);
    expect(skillMeta("ارتجال")?.levels).toBe("PRO");
    expect(skillMeta("قتال مسرحي")?.warn).toBe(true);
    expect(skillLabel("موديلنج وعروض أزياء", "en")).toBe("Modelling & runway");
  });

  it("renames Speech & languages and extends languages and voice", () => {
    const talk = group("talk");
    expect(talk.name).toEqual({ ar: "الصوت واللغات", en: "Voice & languages" });
    expect(skillMeta("روسي")?.levels).toBe("LANG");
    expect(skillLabel("صيني", "en")).toBe("Chinese");
    expect(skillLabel("راب", "en")).toBe("Rap");
    expect(skillLabel("تلاوة قرآن", "en")).toBe("Quran recitation");
  });

  it("adds the missing dances, sports, combat, instruments, driving and trades", () => {
    expect(values(group("move"))).toEqual(
      expect.arrayContaining(["تنورة", "تحطيب", "رقص معاصر", "دبكة"]),
    );
    expect(skillLabel("تحطيب", "en")).toBe("Tahtib (stick dance)");
    expect(skillLabel("جيم", "en")).toBe("Gym & fitness");
    expect(values(group("sport"))).toEqual(
      expect.arrayContaining([
        "كرة طايرة",
        "اسكواش",
        "يوجا",
        "سكيت بورد",
        "باتيناج",
        "كونغ فو",
        "كيك بوكسينج",
        "مصارعة",
        "فنون قتالية مختلطة",
      ]),
    );
    expect(skillMeta("فنون قتالية مختلطة")).toMatchObject({
      warn: true,
      levels: "PRO",
    });
    expect(skillMeta("مصارعة")?.groupId).toBe("sport");
    expect(values(group("music"))).toEqual(
      expect.arrayContaining(["قانون", "أورج", "ساكسفون", "ترومبيت", "دي جي"]),
    );
    expect(skillMeta("ميكروباص")?.kidHide).toBe(true);
    expect(skillMeta("عربية نقل")?.kidHide).toBe(true);
    expect(skillLabel("مركب", "en")).toBe("Boat");
    expect(values(group("work"))).toEqual(
      expect.arrayContaining(["رسم", "خط عربي", "باريستا", "تصوير"]),
    );
  });
});
