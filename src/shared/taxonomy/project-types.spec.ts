import { ProjectTypeValues } from "../enums/index";

import {
  LEGACY_PROJECT_TYPE_MAP,
  PROJECT_TYPE_TAXONOMY_SEED,
} from "./project-type-seed";
import {
  buildProjectTypeIndex,
  CreateProjectTypeGroupInput,
  CreateProjectTypeInput,
  isProjectTypeKey,
  pickableProjectTypeGroups,
  projectTypeKeyFromLabel,
  projectTypeLabelFromIndex,
  projectTypeTaxonomyEtag,
  ProjectTypeTaxonomyView,
  ProjectTypeUsageResponse,
  ReorderProjectTypeTaxonomyInput,
  UpdateProjectTypeGroupInput,
  UpdateProjectTypeInput,
  type ProjectTypeTaxonomyView as View,
} from "./project-types";

const allTypes = (view: View) =>
  view.groups.flatMap((group) => group.types.map((type) => type));

describe("PROJECT_TYPE_TAXONOMY_SEED", () => {
  it("is a valid revision-0 view", () => {
    expect(ProjectTypeTaxonomyView.parse(PROJECT_TYPE_TAXONOMY_SEED)).toEqual(
      PROJECT_TYPE_TAXONOMY_SEED,
    );
    expect(PROJECT_TYPE_TAXONOMY_SEED.revision).toBe(0);
  });

  it("has unique, UPPER_SNAKE keys, unique ids and unique group slugs", () => {
    const types = allTypes(PROJECT_TYPE_TAXONOMY_SEED);
    const keys = types.map((type) => type.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) expect(isProjectTypeKey(key)).toBe(true);
    const ids = [
      ...PROJECT_TYPE_TAXONOMY_SEED.groups.map((group) => group.id),
      ...types.map((type) => type.id),
    ];
    expect(new Set(ids).size).toBe(ids.length);
    const slugs = PROJECT_TYPE_TAXONOMY_SEED.groups.map((group) => group.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  it("starts with nothing archived and both labels on every node", () => {
    for (const group of PROJECT_TYPE_TAXONOMY_SEED.groups) {
      expect(group.archived).toBe(false);
      expect(group.name.ar.length).toBeGreaterThan(0);
      expect(group.name.en.length).toBeGreaterThan(0);
      for (const type of group.types) {
        expect(type.archived).toBe(false);
        expect(type.label.ar.length).toBeGreaterThan(0);
        expect(type.label.en.length).toBeGreaterThan(0);
      }
    }
  });

  it("holds the provisional list: the 8 old values, each its own legacy type", () => {
    const types = allTypes(PROJECT_TYPE_TAXONOMY_SEED);
    expect(types.map((type) => type.key)).toEqual([...ProjectTypeValues]);
    for (const type of types) expect(type.legacyType).toBe(type.key);
    expect(PROJECT_TYPE_TAXONOMY_SEED.groups).toHaveLength(1);
  });
});

describe("LEGACY_PROJECT_TYPE_MAP", () => {
  const index = buildProjectTypeIndex(PROJECT_TYPE_TAXONOMY_SEED);

  it("covers every old value", () => {
    expect(Object.keys(LEGACY_PROJECT_TYPE_MAP).sort()).toEqual(
      [...ProjectTypeValues].sort(),
    );
  });

  it.each(ProjectTypeValues.map((value) => [value]))(
    "maps %s to a seeded type whose legacyType is %s again (a set-2 build reads back what it wrote)",
    (legacy) => {
      const entry = index.get(LEGACY_PROJECT_TYPE_MAP[legacy]);
      expect(entry).toBeDefined();
      expect(entry?.legacyType).toBe(legacy);
    },
  );

  it("is the identity while the list is provisional", () => {
    for (const legacy of ProjectTypeValues) {
      expect(LEGACY_PROJECT_TYPE_MAP[legacy]).toBe(legacy);
    }
  });
});

describe("projectTypeKeyFromLabel", () => {
  it.each([
    ["Feature film", "FEATURE_FILM"],
    ["  Voice & Audio   production ", "VOICE_AUDIO_PRODUCTION"],
    ["Café-concert", "CAFE_CONCERT"],
    ["360° video", "360_VIDEO"],
    ["TV", "TV"],
    ["فيلم", ""],
  ])("%s → %s", (label, key) => {
    expect(projectTypeKeyFromLabel(label)).toBe(key);
  });

  it("caps the key length without a trailing underscore", () => {
    const key = projectTypeKeyFromLabel(`${"a".repeat(63)} b`);
    expect(key.length).toBeLessThanOrEqual(64);
    expect(key.endsWith("_")).toBe(false);
  });
});

describe("isProjectTypeKey", () => {
  it.each([
    ["FILM", true],
    ["MUSIC_VIDEO", true],
    ["360_VIDEO", true],
    ["film", false],
    ["_FILM", false],
    ["FILM_", false],
    ["", false],
  ])("%s → %s", (key, ok) => {
    expect(isProjectTypeKey(key)).toBe(ok);
  });
});

describe("index helpers", () => {
  const view: View = {
    revision: 3,
    groups: [
      {
        id: "g1",
        slug: "film",
        name: { ar: "سينما", en: "Film" },
        archived: true,
        types: [
          {
            id: "t1",
            key: "FEATURE_FILM",
            label: { ar: "فيلم روائي", en: "Feature film" },
            archived: false,
            legacyType: "FILM",
          },
        ],
      },
      {
        id: "g2",
        slug: "tv",
        name: { ar: "تلفزيون", en: "TV" },
        archived: false,
        types: [
          {
            id: "t2",
            key: "SERIES",
            label: { ar: "مسلسل", en: "Series" },
            archived: true,
            legacyType: "TV",
          },
          {
            id: "t3",
            key: "TALK_SHOW",
            label: { ar: "توك شو", en: "Talk show" },
            archived: false,
            legacyType: "TV",
          },
        ],
      },
    ],
  };

  it("indexes every type by key, archived when the type or its group is", () => {
    const index = buildProjectTypeIndex(view);
    expect(index.get("FEATURE_FILM")).toMatchObject({
      typeId: "t1",
      groupSlug: "film",
      legacyType: "FILM",
      archived: true,
    });
    expect(index.get("SERIES")?.archived).toBe(true);
    expect(index.get("TALK_SHOW")?.archived).toBe(false);
    expect(index.size).toBe(3);
  });

  it("labels a stored key, falling back to the key itself", () => {
    const index = buildProjectTypeIndex(view);
    expect(projectTypeLabelFromIndex(index, "TALK_SHOW", "ar")).toBe("توك شو");
    expect(projectTypeLabelFromIndex(index, "GONE", "en")).toBe("GONE");
  });

  it("offers pickers only live groups and types, dropping emptied groups", () => {
    expect(pickableProjectTypeGroups(view)).toEqual([
      { ...view.groups[1], types: [view.groups[1].types[1]] },
    ]);
  });

  it("names the ETag after the list and revision", () => {
    expect(projectTypeTaxonomyEtag(7)).toBe('"project-types-r7"');
  });
});

describe("admin inputs", () => {
  it("trims labels and requires both languages, 1..60 characters", () => {
    expect(
      CreateProjectTypeInput.parse({
        label: { ar: "  فيلم   قصير ", en: " Short   film " },
        legacyType: "SHORT_FILM",
      }),
    ).toEqual({
      label: { ar: "فيلم قصير", en: "Short film" },
      legacyType: "SHORT_FILM",
    });
    for (const label of [
      { ar: "فيلم" },
      { ar: "   ", en: "Film" },
      { ar: "فيلم", en: "x".repeat(61) },
    ]) {
      expect(
        CreateProjectTypeInput.safeParse({ label, legacyType: "FILM" }).success,
      ).toBe(false);
    }
  });

  it("refuses an unknown legacy type", () => {
    expect(
      CreateProjectTypeInput.safeParse({
        label: { ar: "بودكاست", en: "Podcast" },
        legacyType: "PODCAST",
      }).success,
    ).toBe(false);
  });

  it("requires a group name", () => {
    expect(CreateProjectTypeGroupInput.safeParse({}).success).toBe(false);
    expect(
      CreateProjectTypeGroupInput.parse({ name: { ar: "صوت", en: "Audio" } }),
    ).toEqual({ name: { ar: "صوت", en: "Audio" } });
  });

  it("patches need at least one known field", () => {
    expect(UpdateProjectTypeGroupInput.safeParse({}).success).toBe(false);
    expect(UpdateProjectTypeGroupInput.safeParse({ slug: "new" }).success).toBe(
      false,
    );
    expect(UpdateProjectTypeGroupInput.parse({ archived: true })).toEqual({
      archived: true,
    });
    expect(UpdateProjectTypeInput.safeParse({}).success).toBe(false);
    expect(UpdateProjectTypeInput.safeParse({ key: "X" }).success).toBe(false);
    expect(
      UpdateProjectTypeInput.parse({ groupId: "g2", legacyType: "TV" }),
    ).toEqual({ groupId: "g2", legacyType: "TV" });
  });

  it("reorders name each id once", () => {
    expect(
      ReorderProjectTypeTaxonomyInput.safeParse({ ids: ["a", "a"] }).success,
    ).toBe(false);
    expect(ReorderProjectTypeTaxonomyInput.safeParse({ ids: [] }).success).toBe(
      false,
    );
    expect(ReorderProjectTypeTaxonomyInput.parse({ ids: ["a", "b"] })).toEqual({
      ids: ["a", "b"],
    });
  });

  it("usage counts are per type id", () => {
    expect(
      ProjectTypeUsageResponse.parse({
        byTypeId: { t1: { projects: 2, savedSearches: 1, credits: 0 } },
      }),
    ).toEqual({
      byTypeId: { t1: { projects: 2, savedSearches: 1, credits: 0 } },
    });
  });
});
