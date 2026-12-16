import {
  LEGACY_PROJECT_TYPE_MAP,
  PROJECT_TYPE_KEY_MAX_LENGTH,
  type ProjectType,
} from "@shared";

import {
  findDuplicateType,
  legacyValueOwnedBy,
  newProjectTypeKey,
  PROJECT_TYPE_KEY_FALLBACK,
} from "./project-type.rules";

const T = new Date("2026-12-16T10:00:00.000Z");

const TYPES = [
  {
    id: "t1",
    key: "FEATURE_FILM",
    labelAr: "فيلم روائي",
    labelEn: "Feature film",
    archivedAt: null,
  },
  {
    id: "t2",
    key: "PODCAST",
    labelAr: "بودكاست",
    labelEn: "Podcast",
    archivedAt: T,
  },
];

describe("newProjectTypeKey", () => {
  const LIVE_WEB = {
    id: "t3",
    key: "WEB",
    labelAr: "ويب سيريز",
    labelEn: "Web series",
    archivedAt: null,
  };

  it("is the English label in UPPER_SNAKE when the key is free", () => {
    expect(newProjectTypeKey("Talk show", TYPES)).toEqual({
      key: "TALK_SHOW",
    });
  });

  it("points at an archived type holding the label's key (restore it)", () => {
    expect(newProjectTypeKey("Podcast!", TYPES)).toEqual({
      archivedTypeId: "t2",
    });
  });

  it("suffixes the key when a live type with another label holds it", () => {
    expect(newProjectTypeKey("Web", [...TYPES, LIVE_WEB])).toEqual({
      key: "WEB_2",
    });
    expect(
      newProjectTypeKey("Web", [
        ...TYPES,
        LIVE_WEB,
        { ...LIVE_WEB, id: "t4", key: "WEB_2", archivedAt: T },
        { ...LIVE_WEB, id: "t5", key: "WEB_3" },
      ]),
    ).toEqual({ key: "WEB_4" });
  });

  it("keeps a suffixed key within the maximum length", () => {
    const long = "A".repeat(PROJECT_TYPE_KEY_MAX_LENGTH);
    const taken = [{ ...TYPES[0]!, key: long }];
    const result = newProjectTypeKey(long, taken);
    expect(result).toEqual({
      key: `${"A".repeat(PROJECT_TYPE_KEY_MAX_LENGTH - 2)}_2`,
    });
  });

  it("falls back to a numbered key when the label has no latin letters", () => {
    expect(newProjectTypeKey("فيلم", TYPES)).toEqual({
      key: PROJECT_TYPE_KEY_FALLBACK,
    });
    const fallbacks = [
      PROJECT_TYPE_KEY_FALLBACK,
      `${PROJECT_TYPE_KEY_FALLBACK}_2`,
    ].map((key, i) => ({ ...TYPES[1]!, id: `f${i}`, key }));
    // Even archived: an unrelated label never "restores" a fallback key.
    expect(newProjectTypeKey("فيلم", fallbacks)).toEqual({
      key: `${PROJECT_TYPE_KEY_FALLBACK}_3`,
    });
  });
});

describe("findDuplicateType", () => {
  it("clashes on either label of an active type, folded", () => {
    expect(
      findDuplicateType({ ar: "جديد", en: "  feature   FILM " }, TYPES),
    ).toBe("t1");
    expect(findDuplicateType({ ar: "فيلم روائي", en: "Movie" }, TYPES)).toBe(
      "t1",
    );
  });

  it("ignores the labels of archived types and the type being edited", () => {
    expect(
      findDuplicateType({ ar: "بودكاست", en: "Podcast" }, TYPES),
    ).toBeNull();
    expect(
      findDuplicateType({ ar: "فيلم روائي", en: "Feature film" }, TYPES, "t1"),
    ).toBeNull();
  });
});

describe("legacyValueOwnedBy", () => {
  it("names the old value whose map entry points at the key", () => {
    const map: Record<ProjectType, string> = {
      ...LEGACY_PROJECT_TYPE_MAP,
      FILM: "FEATURE_FILM",
    };
    expect(legacyValueOwnedBy("FEATURE_FILM", map)).toBe("FILM");
    expect(legacyValueOwnedBy("TV", map)).toBe("TV");
    expect(legacyValueOwnedBy("TALK_SHOW", map)).toBeNull();
  });
});
