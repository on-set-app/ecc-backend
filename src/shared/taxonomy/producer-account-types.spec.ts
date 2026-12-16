import {
  buildProducerAccountTypeIndex,
  CreateProducerAccountTypeInput,
  PRODUCER_ACCOUNT_DEFAULT_TYPE_KEYS,
  PRODUCER_ACCOUNT_GROUPS,
  PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED,
  pickableProducerAccountTypes,
  producerAccountTypeKeyFromLabel,
  producerAccountTypesEtag,
  ProducerAccountTypeTaxonomyView,
  ReorderProducerAccountTypesInput,
  UpdateProducerAccountTypeInput,
  type ProducerAccountTypeTaxonomyView as TaxonomyView,
} from "@shared";

describe("producer account types — seed (round 4 set 3)", () => {
  it("is revision 0 and parses as the public view", () => {
    expect(PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED.revision).toBe(0);
    expect(
      ProducerAccountTypeTaxonomyView.parse(
        PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED,
      ),
    ).toEqual(PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED);
  });

  it("lists all four groups in display order, with names and entity types from the group table", () => {
    expect(
      PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED.groups.map((g) => [
        g.group,
        g.name,
        g.entityType,
      ]),
    ).toEqual(
      PRODUCER_ACCOUNT_GROUPS.map((m) => [m.group, m.label, m.entityType]),
    );
  });

  it("holds each group's default type with the agreed labels", () => {
    expect(
      PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED.groups.map((g) => [g.group, g.types]),
    ).toEqual([
      [
        "PRODUCTION_COMPANY",
        [
          {
            id: "pat_media_production_house",
            key: "MEDIA_PRODUCTION_HOUSE",
            label: { ar: "شركة إنتاج فني", en: "Media Production House" },
            archived: false,
          },
        ],
      ],
      [
        "BRAND",
        [
          {
            id: "pat_brand",
            key: "BRAND",
            label: { ar: "براند", en: "Brand" },
            archived: false,
          },
        ],
      ],
      [
        "AGENCY",
        [
          {
            id: "pat_advertising_agency",
            key: "ADVERTISING_AGENCY",
            label: { ar: "وكالة إعلانات", en: "Advertising Agency" },
            archived: false,
          },
        ],
      ],
      [
        "INDEPENDENT",
        [
          {
            id: "pat_producer",
            key: "PRODUCER",
            label: { ar: "منتج", en: "Producer" },
            archived: false,
          },
        ],
      ],
    ]);
    for (const group of PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED.groups) {
      expect(group.types.map((t) => t.key)).toContain(
        PRODUCER_ACCOUNT_DEFAULT_TYPE_KEYS[group.group],
      );
    }
  });

  it("keys every seeded type as its English label would be keyed", () => {
    for (const group of PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED.groups) {
      for (const type of group.types) {
        expect(producerAccountTypeKeyFromLabel(type.label.en)).toBe(type.key);
      }
    }
  });
});

describe("producerAccountTypeKeyFromLabel", () => {
  it.each([
    ["Media Production House", "MEDIA_PRODUCTION_HOUSE"],
    ["  Casting & Talent  agency ", "CASTING_TALENT_AGENCY"],
    ["Café-Studio", "CAFE_STUDIO"],
    ["3D / VFX house", "3D_VFX_HOUSE"],
    ["شركة", ""],
  ])("%s → %s", (label, key) => {
    expect(producerAccountTypeKeyFromLabel(label)).toBe(key);
  });

  it("never exceeds the key limit or ends on an underscore", () => {
    const key = producerAccountTypeKeyFromLabel(`${"a".repeat(63)} b`);
    expect(key.length).toBeLessThanOrEqual(64);
    expect(key.endsWith("_")).toBe(false);
  });
});

describe("producer account types — etag and lookups", () => {
  it("names the ETag after the list and its revision", () => {
    expect(producerAccountTypesEtag(7)).toBe('"producer-account-types-r7"');
  });

  const view: TaxonomyView = {
    revision: 3,
    groups: PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED.groups.map((g) =>
      g.group === "AGENCY"
        ? {
            ...g,
            types: [
              ...g.types,
              {
                id: "t_old",
                key: "OLD_AGENCY",
                label: { ar: "قديم", en: "Old agency" },
                archived: true,
              },
            ],
          }
        : g,
    ),
  };

  it("indexes every type by key with its group, archived ones included", () => {
    const index = buildProducerAccountTypeIndex(view);
    expect(index.get("OLD_AGENCY")).toEqual({
      id: "t_old",
      key: "OLD_AGENCY",
      group: "AGENCY",
      archived: true,
    });
    expect(index.get("PRODUCER")?.group).toBe("INDEPENDENT");
    expect(index.size).toBe(5);
  });

  it("offers only a group's live types for picking", () => {
    expect(
      pickableProducerAccountTypes(view, "AGENCY").map((t) => t.key),
    ).toEqual(["ADVERTISING_AGENCY"]);
  });
});

describe("producer account types — admin inputs", () => {
  it("trims labels and requires both languages, 1..60", () => {
    expect(
      CreateProducerAccountTypeInput.parse({
        group: "AGENCY",
        label: { ar: "  وكالة كاستينج ", en: " Casting   agency " },
      }).label,
    ).toEqual({ ar: "وكالة كاستينج", en: "Casting agency" });
    for (const label of [
      { ar: "", en: "X" },
      { ar: "س", en: " " },
      { ar: "س", en: "x".repeat(61) },
      { en: "X" },
    ]) {
      expect(
        CreateProducerAccountTypeInput.safeParse({ group: "AGENCY", label })
          .success,
      ).toBe(false);
    }
  });

  it("refuses an unknown group and an English label that gives no key", () => {
    expect(
      CreateProducerAccountTypeInput.safeParse({
        group: "STUDIO",
        label: { ar: "س", en: "X" },
      }).success,
    ).toBe(false);
    const noKey = CreateProducerAccountTypeInput.safeParse({
      group: "AGENCY",
      label: { ar: "وكالة", en: "وكالة" },
    });
    expect(noKey.success).toBe(false);
    expect(noKey.error?.issues[0].path).toEqual(["label", "en"]);
  });

  it("takes label and/or archived on update, nothing else, at least one", () => {
    expect(UpdateProducerAccountTypeInput.safeParse({}).success).toBe(false);
    expect(
      UpdateProducerAccountTypeInput.safeParse({ archived: true }).success,
    ).toBe(true);
    expect(
      UpdateProducerAccountTypeInput.safeParse({ group: "BRAND" }).success,
    ).toBe(false);
    expect(
      UpdateProducerAccountTypeInput.safeParse({ key: "NEW_KEY" }).success,
    ).toBe(false);
  });

  it("requires unique ids in a reorder", () => {
    expect(
      ReorderProducerAccountTypesInput.safeParse({ ids: ["a", "a"] }).success,
    ).toBe(false);
    expect(
      ReorderProducerAccountTypesInput.safeParse({ ids: [] }).success,
    ).toBe(false);
    expect(
      ReorderProducerAccountTypesInput.safeParse({ ids: ["a", "b"] }).success,
    ).toBe(true);
  });
});
