import { ALL_SKILL_VALUES, SKILL_GROUPS } from "./skills";
import {
  buildSkillIndex,
  CreateSkillInput,
  isSkillGroupIcon,
  pickableGroups,
  ReorderSkillTaxonomyInput,
  SEED_ARCHIVED_SKILL_VALUES,
  SKILL_TAXONOMY_SEED,
  skillLabelFromIndex,
  SkillTaxonomyView,
  UpdateSkillInput,
} from "./skill-taxonomy";

describe("SKILL_TAXONOMY_SEED", () => {
  it("is a valid taxonomy view holding every static skill exactly once", () => {
    expect(SkillTaxonomyView.parse(SKILL_TAXONOMY_SEED)).toEqual(
      SKILL_TAXONOMY_SEED,
    );
    const values = SKILL_TAXONOMY_SEED.groups.flatMap((g) =>
      g.sections.flatMap((s) => s.skills.map((k) => k.value)),
    );
    expect(values).toEqual([...ALL_SKILL_VALUES]);
  });

  it("keeps the static group order and gives every group an allowed icon", () => {
    expect(SKILL_TAXONOMY_SEED.groups.map((g) => g.slug)).toEqual(
      SKILL_GROUPS.map((g) => g.id),
    );
    for (const group of SKILL_TAXONOMY_SEED.groups) {
      expect(isSkillGroupIcon(group.icon)).toBe(true);
    }
  });

  it("starts the voice-over skills archived (round 3 decision 3)", () => {
    const index = buildSkillIndex(SKILL_TAXONOMY_SEED);
    for (const value of SEED_ARCHIVED_SKILL_VALUES) {
      expect(index.get(value)?.archived).toBe(true);
    }
    const adult = pickableGroups(SKILL_TAXONOMY_SEED, "adult");
    const offered = adult.flatMap((g) =>
      g.sections.flatMap((s) => s.skills.map((k) => k.value)),
    );
    for (const value of SEED_ARCHIVED_SKILL_VALUES) {
      expect(offered).not.toContain(value);
    }
  });

  it("maps the kid flags onto audiences", () => {
    const bySlug = new Map(SKILL_TAXONOMY_SEED.groups.map((g) => [g.slug, g]));
    expect(bySlug.get("school")?.audience).toBe("KIDS");
    expect(bySlug.get("drive")?.audience).toBe("ADULTS");
    expect(bySlug.get("perform")?.audience).toBe("ALL");
  });
});

describe("pickableGroups", () => {
  it("hides KIDS groups from adults and ADULTS groups plus hide-for-kids items from kids", () => {
    const adult = pickableGroups(SKILL_TAXONOMY_SEED, "adult").map(
      (g) => g.slug,
    );
    const kid = pickableGroups(SKILL_TAXONOMY_SEED, "kid");
    expect(adult).not.toContain("school");
    expect(adult).toContain("drive");
    expect(kid.map((g) => g.slug)).toContain("school");
    expect(kid.map((g) => g.slug)).not.toContain("drive");
    const kidValues = kid.flatMap((g) =>
      g.sections.flatMap((s) => s.skills.map((k) => k.value)),
    );
    expect(kidValues).not.toContain("Stunts");
  });

  it("drops archived groups", () => {
    const taxonomy = {
      ...SKILL_TAXONOMY_SEED,
      groups: SKILL_TAXONOMY_SEED.groups.map((g) =>
        g.slug === "music" ? { ...g, archived: true } : g,
      ),
    };
    expect(pickableGroups(taxonomy, "adult").map((g) => g.slug)).not.toContain(
      "music",
    );
    // …but its skills still resolve labels for stored picks.
    expect(skillLabelFromIndex(buildSkillIndex(taxonomy), "عود", "en")).toBe(
      "Oud",
    );
  });
});

describe("skillLabelFromIndex", () => {
  it("renders unknown (legacy) values as stored", () => {
    const index = buildSkillIndex(SKILL_TAXONOMY_SEED);
    expect(skillLabelFromIndex(index, "رقص", "en")).toBe("رقص");
    expect(skillLabelFromIndex(index, "سباحة", "en")).toBe("Swimming");
  });
});

describe("admin inputs", () => {
  it("normalizes label whitespace and bounds length", () => {
    const parsed = CreateSkillInput.parse({
      label: { ar: "  رقص   تنورة ", en: " Tanoura  spin " },
    });
    expect(parsed.label).toEqual({ ar: "رقص تنورة", en: "Tanoura spin" });
    expect(parsed.warn).toBe(false);
    expect(() =>
      CreateSkillInput.parse({ label: { ar: "   ", en: "x" } }),
    ).toThrow();
    expect(() =>
      CreateSkillInput.parse({ label: { ar: "ا".repeat(61), en: "x" } }),
    ).toThrow();
  });

  it("rejects empty and unknown-field updates", () => {
    expect(() => UpdateSkillInput.parse({})).toThrow();
    expect(() => UpdateSkillInput.parse({ value: "x" })).toThrow();
    expect(UpdateSkillInput.parse({ archived: true })).toEqual({
      archived: true,
    });
  });

  it("rejects duplicate reorder ids", () => {
    expect(() =>
      ReorderSkillTaxonomyInput.parse({ ids: ["a", "a"] }),
    ).toThrow();
  });
});
