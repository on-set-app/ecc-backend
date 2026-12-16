import { ZodError } from "zod";

import fixture from "../../../../test/fixtures/project-type-import.fixture.json";

import {
  formatProjectTypeImportIssues,
  parseProjectTypeImport,
} from "./project-type-import.schema";

type Raw = typeof fixture;

/** The fixture with `edit` applied to a deep copy. */
function variant(edit: (raw: Raw) => void): unknown {
  const raw = JSON.parse(JSON.stringify(fixture)) as Raw;
  edit(raw);
  return raw;
}

function issuesOf(raw: unknown): string[] {
  try {
    parseProjectTypeImport(raw);
    return [];
  } catch (error) {
    if (!(error instanceof ZodError)) throw error;
    return formatProjectTypeImportIssues(error);
  }
}

describe("parseProjectTypeImport", () => {
  it("accepts the fixture and defaults archived to false", () => {
    const content = parseProjectTypeImport(fixture);
    expect(content.groups.map((g) => g.slug)).toEqual([
      "film",
      "tv",
      "general",
    ]);
    expect(content.groups[0]!.archived).toBe(false);
    expect(content.groups[2]!.types.at(-1)).toMatchObject({
      key: "RADIO_AD",
      archived: true,
    });
  });

  it("trims labels", () => {
    const content = parseProjectTypeImport(
      variant((raw) => {
        raw.groups[0]!.types[0]!.label.en = "  Feature film ";
      }),
    );
    expect(content.groups[0]!.types[0]!.label.en).toBe("Feature film");
  });

  it.each([
    [
      "a repeated slug",
      (raw: Raw) => {
        raw.groups[1]!.slug = "film";
      },
      'groups.1: slug "film" repeats (first at groups.0)',
    ],
    [
      "a repeated key",
      (raw: Raw) => {
        raw.groups[1]!.types[0]!.key = "FEATURE_FILM";
      },
      'groups.1.types.0: key "FEATURE_FILM" repeats (first at groups.0.types.0)',
    ],
    [
      "two live types with one label",
      (raw: Raw) => {
        raw.groups[1]!.types[1]!.label.en = "feature  FILM";
      },
      'groups.1.types.1: type label "feature film" repeats (first at groups.0.types.0)',
    ],
    [
      "two groups with one name",
      (raw: Raw) => {
        raw.groups[2]!.name.ar = "سينما";
      },
      'groups.2: group name "سينما" repeats (first at groups.0)',
    ],
    [
      "a key that is not UPPER_SNAKE",
      (raw: Raw) => {
        raw.groups[0]!.types[2]!.key = "Documentary";
      },
      "groups.0.types.2.key: must be UPPER_SNAKE (A-Z, 0-9, _)",
    ],
    [
      "a slug with capitals",
      (raw: Raw) => {
        raw.groups[0]!.slug = "Film";
      },
      "groups.0.slug: must be lower-case words joined by -",
    ],
    [
      "a map entry to a key the file lacks",
      (raw: Raw) => {
        raw.legacyMap.FILM = "MOVIE";
      },
      "legacyMap.FILM: MOVIE is not a type in the file",
    ],
    [
      "a map entry to an archived type",
      (raw: Raw) => {
        raw.legacyMap.COMMERCIAL = "RADIO_AD";
      },
      "legacyMap.COMMERCIAL: RADIO_AD is archived",
    ],
    [
      "a map entry to a type standing for another value (§3.4)",
      (raw: Raw) => {
        raw.legacyMap.FILM = "SHORT_FILM";
      },
      "legacyMap.FILM: SHORT_FILM has legacyType SHORT_FILM, not FILM",
    ],
  ])("refuses %s", (_label, edit, expected) => {
    expect(issuesOf(variant(edit))).toContain(expected);
  });

  it("allows the same label on an archived type and a live one", () => {
    expect(
      issuesOf(
        variant((raw) => {
          raw.groups[2]!.types.at(-1)!.label = {
            ar: "إعلان",
            en: "Commercial",
          };
        }),
      ),
    ).toEqual([]);
  });

  it("needs all eight old values in the map and nothing else", () => {
    const missing = variant((raw) => {
      delete (raw.legacyMap as Partial<Raw["legacyMap"]>).WEB;
    });
    expect(issuesOf(missing)).toContain("legacyMap.WEB: Required");
    const extra = variant((raw) => {
      (raw.legacyMap as Record<string, string>).PODCAST = "PODCAST";
    });
    expect(issuesOf(extra).join("\n")).toMatch(/Unrecognized key/);
  });
});
