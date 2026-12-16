import { LEGACY_PROJECT_TYPE_MAP, type ProjectType } from "@shared";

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
  it("is the English label in UPPER_SNAKE", () => {
    expect(newProjectTypeKey("Talk show", new Set(["FILM"]))).toBe("TALK_SHOW");
  });

  it("returns a taken key as is, so the caller reports the clash", () => {
    expect(newProjectTypeKey("Feature film", new Set(["FEATURE_FILM"]))).toBe(
      "FEATURE_FILM",
    );
  });

  it("falls back to a numbered key when the label has no latin letters", () => {
    expect(newProjectTypeKey("فيلم", new Set())).toBe(
      PROJECT_TYPE_KEY_FALLBACK,
    );
    expect(
      newProjectTypeKey(
        "فيلم",
        new Set([PROJECT_TYPE_KEY_FALLBACK, `${PROJECT_TYPE_KEY_FALLBACK}_2`]),
      ),
    ).toBe(`${PROJECT_TYPE_KEY_FALLBACK}_3`);
  });
});

describe("findDuplicateType", () => {
  it("clashes on a generated key held by any type, archived included", () => {
    expect(
      findDuplicateType(
        { ar: "بودكاست صوتي", en: "Audio podcast" },
        "PODCAST",
        TYPES,
      ),
    ).toBe("t2");
  });

  it("clashes on either label of an active type, folded", () => {
    expect(
      findDuplicateType({ ar: "جديد", en: "  feature   FILM " }, "X", TYPES),
    ).toBe("t1");
    expect(
      findDuplicateType({ ar: "فيلم روائي", en: "Movie" }, "X", TYPES),
    ).toBe("t1");
  });

  it("ignores the labels of archived types and the type being edited", () => {
    expect(
      findDuplicateType({ ar: "بودكاست", en: "Podcast" }, null, TYPES),
    ).toBeNull();
    expect(
      findDuplicateType(
        { ar: "فيلم روائي", en: "Feature film" },
        null,
        TYPES,
        "t1",
      ),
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
