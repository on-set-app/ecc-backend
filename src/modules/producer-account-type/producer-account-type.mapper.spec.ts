import type { ProducerAccountType } from "@prisma/client";

import {
  PRODUCER_ACCOUNT_GROUPS,
  PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED,
  ProducerAccountTypeTaxonomyView,
} from "@shared";

import { toProducerAccountTypeTaxonomyView } from "./producer-account-type.mapper";

const T = new Date("2026-12-16T10:00:00.000Z");

function row(
  overrides: Partial<ProducerAccountType> & Pick<ProducerAccountType, "key">,
): ProducerAccountType {
  return {
    id: `id_${overrides.key}`,
    group: "AGENCY",
    labelAr: "عربي",
    labelEn: "English",
    position: 0,
    archivedAt: null,
    createdAt: T,
    updatedAt: T,
    ...overrides,
  };
}

describe("toProducerAccountTypeTaxonomyView", () => {
  it("always lists the four groups in display order, even with no types", () => {
    const view = toProducerAccountTypeTaxonomyView(4, []);
    expect(ProducerAccountTypeTaxonomyView.parse(view)).toEqual(view);
    expect(view.revision).toBe(4);
    expect(view.groups.map((g) => [g.group, g.name, g.entityType])).toEqual(
      PRODUCER_ACCOUNT_GROUPS.map((m) => [m.group, m.label, m.entityType]),
    );
    expect(view.groups.every((g) => g.types.length === 0)).toBe(true);
  });

  it("puts each type in its group, in the order given, archived ones flagged", () => {
    const view = toProducerAccountTypeTaxonomyView(2, [
      row({ key: "B", group: "AGENCY", position: 1, labelEn: "Bee" }),
      row({ key: "A", group: "AGENCY", position: 0, archivedAt: T }),
      row({ key: "P", group: "INDEPENDENT", labelAr: "منتج" }),
    ]);
    const agency = view.groups.find((g) => g.group === "AGENCY");
    expect(agency?.types).toEqual([
      {
        id: "id_B",
        key: "B",
        label: { ar: "عربي", en: "Bee" },
        archived: false,
      },
      {
        id: "id_A",
        key: "A",
        label: { ar: "عربي", en: "English" },
        archived: true,
      },
    ]);
    expect(
      view.groups.find((g) => g.group === "INDEPENDENT")?.types[0].label.ar,
    ).toBe("منتج");
  });

  it("rebuilds the seed from the seed's own rows", () => {
    const rows = PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED.groups.flatMap((g) =>
      g.types.map((t, position) =>
        row({
          id: t.id,
          key: t.key,
          group: g.group,
          labelAr: t.label.ar,
          labelEn: t.label.en,
          position,
        }),
      ),
    );
    expect(toProducerAccountTypeTaxonomyView(0, rows)).toEqual(
      PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED,
    );
  });
});
