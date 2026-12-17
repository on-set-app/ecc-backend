import fixture from "../../../../test/fixtures/skill-taxonomy-import.fixture.json";

import {
  formatSkillTaxonomyImportIssues,
  parseSkillTaxonomyImport,
  SkillTaxonomyImportFile,
} from "./skill-taxonomy-import.schema";

type Raw = Record<string, unknown> & {
  groups: Array<Record<string, unknown>>;
};

/** A fresh, mutable copy of the fixture. */
function raw(): Raw {
  return JSON.parse(JSON.stringify(fixture)) as Raw;
}

function sections(file: Raw, group = 0): Array<Record<string, unknown>> {
  return file.groups[group]!.sections as Array<Record<string, unknown>>;
}

function skills(file: Raw, group = 0, section = 0) {
  return sections(file, group)[section]!.skills as Array<
    Record<string, unknown>
  >;
}

/** "path: message" lines of a refused file. */
function refusal(file: unknown): string[] {
  const parsed = SkillTaxonomyImportFile.safeParse(file);
  if (parsed.success) throw new Error("expected the file to be refused");
  return formatSkillTaxonomyImportIssues(parsed.error);
}

describe("SkillTaxonomyImportFile", () => {
  it("parses the fixture and fills the defaults", () => {
    const content = parseSkillTaxonomyImport(fixture);
    const perform = content.groups[0]!;
    expect(perform.audience).toBe("ALL");
    expect(perform.archived).toBe(false);
    expect(perform.sections[0]!.title).toBeNull();
    expect(perform.sections[1]!.levels).toBeNull();
    expect(perform.sections[0]!.skills[0]).toEqual({
      value: "ارتجال",
      label: { ar: "ارتجال", en: "Improv" },
      warn: false,
      hideForKids: false,
      archived: false,
    });
    expect(content.groups[1]!.sections[0]!.levels).toBe("BACKGROUND");
    expect(content.rewrites).toEqual([
      { from: "سيارة أوتوماتيك", to: "سيارة مانيوال" },
      { from: "قتال مسرحي", to: "Stunts" },
    ]);
  });

  it("normalizes label whitespace but never touches a value", () => {
    const file = raw();
    skills(file)[0]!.label = { ar: "  ارتجال   حر ", en: "Improv" };
    expect(
      parseSkillTaxonomyImport(file).groups[0]!.sections[0]!.skills[0]!.label
        .ar,
    ).toBe("ارتجال حر");

    skills(file)[0]!.value = " ارتجال";
    expect(refusal(file)).toEqual([
      "groups.0.sections.0.skills.0.value: a value is stored exactly as written: trim it and use single spaces",
    ]);
  });

  it("refuses unknown keys, icons and scales", () => {
    const file = raw();
    file.groups[0]!.colour = "red";
    file.groups[1]!.icon = "rocket";
    sections(file, 2)[0]!.levels = "EXPERT";
    const lines = refusal(file);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^groups\.0: Unrecognized key/);
    expect(lines[1]).toMatch(/^groups\.1\.icon: /);
    expect(lines[2]).toMatch(/^groups\.2\.sections\.0\.levels: /);
  });

  it("refuses a bad slug or section id", () => {
    const file = raw();
    file.groups[0]!.slug = "Perform Arts";
    sections(file)[0]!.id = "sks perform";
    expect(refusal(file)).toEqual([
      "groups.0.slug: lower-case ascii words joined by '-'",
      "groups.0.sections.0.id: letters, digits, '_' and '-' only",
    ]);
  });

  it("refuses duplicate slugs, section ids, values and group names", () => {
    const file = raw();
    file.groups[2]!.slug = "perform";
    sections(file, 3)[0]!.id = "sks_perform_0";
    skills(file, 3, 1)[0]!.value = "ارتجال";
    file.groups[3]!.name = { ar: "السواقة", en: "Sport" };
    expect(refusal(file)).toEqual([
      "groups.2.slug: duplicate group slug perform",
      "groups.3.name: group name clashes with groups.2",
      "groups.3.sections.0.id: duplicate section id sks_perform_0",
      "groups.3.sections.1.skills.0.value: duplicate skill value ارتجال",
    ]);
  });

  it("refuses an active skill whose label another active skill uses", () => {
    const file = raw();
    skills(file, 3, 1)[1]!.label = { ar: "ملاكمة", en: "Kick" };
    skills(file, 3, 1)[2]!.label = { ar: "كاراتيه", en: "improv" };
    expect(refusal(file)).toEqual([
      "groups.3.sections.1.skills.1.label: label clashes with بوكس",
      "groups.3.sections.1.skills.2.label: label clashes with ارتجال",
    ]);
    // An archived skill may share a label (it is never offered).
    const ok = raw();
    skills(ok, 3, 1)[8]!.label = { ar: "ملاكمة", en: "Boxing" };
    expect(() => parseSkillTaxonomyImport(ok)).not.toThrow();
  });

  it("refuses an active skill whose Arabic label is another stored value", () => {
    const file = raw();
    // Archived in the file, and rewritten away: both are still stored values.
    skills(file, 0, 1)[1]!.label = { ar: " فنون  قتالية مختلطة", en: "Game" };
    skills(file, 0, 0)[0]!.label = { ar: "قتال مسرحي", en: "Improv" };
    expect(refusal(file)).toEqual([
      "groups.0.sections.0.skills.0.label.ar: label clashes with the stored value قتال مسرحي",
      "groups.0.sections.1.skills.1.label.ar: label clashes with the stored value فنون قتالية مختلطة",
    ]);
    // Its own value is fine, and so is an archived skill's label.
    const ok = raw();
    skills(ok, 3, 1)[8]!.label = { ar: "بوكس", en: "MMA" };
    expect(() => parseSkillTaxonomyImport(ok)).not.toThrow();
  });

  it("refuses NUL and other control characters in values and labels", () => {
    const file = raw();
    skills(file)[0]!.value = "ارتجال\u0000";
    skills(file)[1]!.label = { ar: "بكاء\u0007", en: "Crying\u007f" };
    file.rewrites = [{ from: "x\u0085", to: "سباحة" }];
    const message = "control characters (NUL included) are not allowed";
    expect(refusal(file)).toEqual([
      `groups.0.sections.0.skills.0.value: ${message}`,
      `groups.0.sections.0.skills.1.label.ar: ${message}`,
      `groups.0.sections.0.skills.1.label.en: ${message}`,
      `rewrites.0.from: ${message}`,
    ]);
  });

  it("only rewrites to a skill the file keeps offering", () => {
    const file = raw();
    file.rewrites = [
      { from: "جيم", to: "مهارة مش موجودة" },
      { from: "جري", to: "فنون قتالية مختلطة" },
      { from: "ارتجال", to: "بكاء عند الطلب" },
      { from: "يوجا", to: "يوجا" },
      { from: "جيم", to: "سباحة" },
    ];
    expect(refusal(file)).toEqual([
      "rewrites.0.to: مهارة مش موجودة is not a skill in this file",
      "rewrites.1.to: فنون قتالية مختلطة is archived in this file",
      "rewrites.2.from: ارتجال is still offered in this file; archive it or drop the rewrite",
      "rewrites.3.to: a value cannot be rewritten to itself",
      "rewrites.4.from: duplicate rewrite of جيم",
    ]);
  });

  it("treats a skill in an archived group as archived for rewrites", () => {
    const file = raw();
    file.groups[3]!.archived = true;
    file.rewrites = [{ from: "جيم", to: "سباحة" }];
    expect(refusal(file)).toEqual([
      "rewrites.0.to: سباحة is archived in this file",
    ]);
  });
});
