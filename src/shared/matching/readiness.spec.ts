import { READINESS_ITEMS } from "../taxonomy/profile";

import {
  computeReadiness,
  notReadyForRole,
  READINESS_DIGITALS_MIN,
  READINESS_NATURAL_PHOTOS_MIN,
  readyTabsOf,
  roleMatchedTabs,
  tabReadyOf,
  type ReadinessInput,
  type TabReadiness,
} from "./readiness";

// =============================================================================
// Talent profile phase (B4) — readiness per tab: each item's boundary, the
// tabs a talent's categories open, and the role-side helpers behind the
// match-score cap.
// =============================================================================

const STAMP = "2026-12-19T10:00:00.000Z";

/** Every item of every tab done; tests take one thing away at a time. */
function complete(overrides: Partial<ReadinessInput> = {}): ReadinessInput {
  return {
    categories: ["ACTOR", "COMMERCIAL_TALENT", "FASHION_MODEL"],
    playingAgeMin: 20,
    playingAgeMax: 28,
    hasShowreel: true,
    creditCount: 1,
    trainingCount: 1,
    naturalPhotoCount: 3,
    sectionsSavedAt: {
      lookChanges: STAMP,
      recentBrands: STAMP,
      notOpenTo: STAMP,
    },
    clothingSize: "M",
    shoeSizeEu: 40,
    digitalsPhotoCount: 4,
    chestCm: 90,
    waistCm: 70,
    hipsCm: 95,
    ...overrides,
  };
}

function tab(readiness: TabReadiness[], name: string): TabReadiness {
  const found = readiness.find((t) => t.tab === name);
  if (!found) throw new Error(`no ${name} tab`);
  return found;
}

function item(
  readiness: TabReadiness[],
  tabName: string,
  key: string,
): boolean {
  const found = tab(readiness, tabName).items.find((i) => i.key === key);
  if (!found) throw new Error(`no ${key} item`);
  return found.done;
}

describe("computeReadiness — shape", () => {
  it("lists the talent's tabs in tab order with every item key, in order", () => {
    const readiness = computeReadiness(
      complete({ categories: ["FASHION_MODEL", "ACTOR", "COMMERCIAL_TALENT"] }),
    );
    expect(readiness.map((t) => t.tab)).toEqual([
      "ACTING",
      "COMMERCIAL",
      "MODELING",
    ]);
    for (const t of readiness) {
      expect(t.items.map((i) => i.key)).toEqual([...READINESS_ITEMS[t.tab]]);
      expect(t).toEqual({
        tab: t.tab,
        ready: true,
        done: 4,
        total: 4,
        items: t.items,
      });
    }
  });

  it("gives only the tabs the categories open", () => {
    expect(
      computeReadiness(complete({ categories: ["EXTRA"] })).map((t) => t.tab),
    ).toEqual(["ACTING"]);
    expect(
      computeReadiness(complete({ categories: ["MODEL", "PARTS_MODEL"] })).map(
        (t) => t.tab,
      ),
    ).toEqual(["MODELING"]);
    expect(
      computeReadiness(complete({ categories: ["CONTENT_CREATOR"] })),
    ).toEqual([]);
    expect(
      computeReadiness(complete({ categories: ["VOICE_OVER", "DANCER"] })),
    ).toEqual([]);
  });

  it("counts done items and is ready only with all of them", () => {
    const readiness = computeReadiness(
      complete({ categories: ["ACTOR"], hasShowreel: false, trainingCount: 0 }),
    );
    expect(readiness).toEqual([
      {
        tab: "ACTING",
        ready: false,
        done: 2,
        total: 4,
        items: [
          { key: "playing_age", done: true },
          { key: "showreel", done: false },
          { key: "credit", done: true },
          { key: "training", done: false },
        ],
      },
    ]);
  });

  it("starts with nothing done for a new profile", () => {
    const readiness = computeReadiness({
      categories: ["ACTOR", "COMMERCIAL_TALENT", "BEAUTY_MODEL"],
      playingAgeMin: null,
      playingAgeMax: null,
      hasShowreel: false,
      creditCount: 0,
      trainingCount: 0,
      naturalPhotoCount: 0,
      sectionsSavedAt: {},
      clothingSize: null,
      shoeSizeEu: null,
      digitalsPhotoCount: 0,
      chestCm: null,
      waistCm: null,
      hipsCm: null,
    });
    // MODELING's model_kind is the only item a category alone can tick.
    expect(readiness.map((t) => [t.tab, t.done, t.ready])).toEqual([
      ["ACTING", 0, false],
      ["COMMERCIAL", 0, false],
      ["MODELING", 1, false],
    ]);
  });
});

describe("computeReadiness — ACTING items", () => {
  const acting = (o: Partial<ReadinessInput>) =>
    computeReadiness(complete({ categories: ["ACTOR"], ...o }));

  it("playing_age needs both ends", () => {
    expect(item(acting({}), "ACTING", "playing_age")).toBe(true);
    expect(
      item(
        acting({ playingAgeMin: null, playingAgeMax: null }),
        "ACTING",
        "playing_age",
      ),
    ).toBe(false);
    expect(item(acting({ playingAgeMax: null }), "ACTING", "playing_age")).toBe(
      false,
    );
  });

  it("showreel needs an active showreel", () => {
    expect(item(acting({ hasShowreel: false }), "ACTING", "showreel")).toBe(
      false,
    );
  });

  it("credit needs one credit of either kind (the count is their sum)", () => {
    expect(item(acting({ creditCount: 0 }), "ACTING", "credit")).toBe(false);
    expect(item(acting({ creditCount: 1 }), "ACTING", "credit")).toBe(true);
  });

  it("training needs one entry", () => {
    expect(item(acting({ trainingCount: 0 }), "ACTING", "training")).toBe(
      false,
    );
  });
});

describe("computeReadiness — COMMERCIAL items", () => {
  const commercial = (o: Partial<ReadinessInput>) =>
    computeReadiness(complete({ categories: ["COMMERCIAL_TALENT"], ...o }));

  it(`natural_photos needs ${READINESS_NATURAL_PHOTOS_MIN} active NATURAL photos`, () => {
    expect(
      item(
        commercial({ naturalPhotoCount: 2 }),
        "COMMERCIAL",
        "natural_photos",
      ),
    ).toBe(false);
    expect(
      item(
        commercial({ naturalPhotoCount: 3 }),
        "COMMERCIAL",
        "natural_photos",
      ),
    ).toBe(true);
    expect(
      item(
        commercial({ naturalPhotoCount: 6 }),
        "COMMERCIAL",
        "natural_photos",
      ),
    ).toBe(true);
  });

  it.each([
    ["lookChanges", "look_changes"],
    ["recentBrands", "recent_brands"],
    ["notOpenTo", "not_open_to"],
  ] as const)(
    "%s counts once saved (whatever was saved, [] included)",
    (section, key) => {
      const unsaved = { ...complete().sectionsSavedAt };
      delete unsaved[section];
      const readiness = commercial({ sectionsSavedAt: unsaved });
      expect(item(readiness, "COMMERCIAL", key)).toBe(false);
      expect(tab(readiness, "COMMERCIAL").ready).toBe(false);
      expect(
        item(
          commercial({ sectionsSavedAt: { ...unsaved, [section]: "" } }),
          "COMMERCIAL",
          key,
        ),
      ).toBe(false);
      // The stamp is all that matters: no list is an input at all.
      expect(item(commercial({}), "COMMERCIAL", key)).toBe(true);
    },
  );
});

describe("computeReadiness — MODELING items", () => {
  const modeling = (o: Partial<ReadinessInput>) =>
    computeReadiness(complete({ categories: ["FASHION_MODEL"], ...o }));

  it("model_kind needs a specific kind: MODEL alone does not count", () => {
    expect(
      item(modeling({ categories: ["MODEL"] }), "MODELING", "model_kind"),
    ).toBe(false);
    expect(tab(modeling({ categories: ["MODEL"] }), "MODELING").ready).toBe(
      false,
    );
    for (const kind of [
      "FASHION_MODEL",
      "BEAUTY_MODEL",
      "FITNESS_MODEL",
      "PARTS_MODEL",
    ]) {
      expect(
        item(
          modeling({ categories: ["MODEL", kind] }),
          "MODELING",
          "model_kind",
        ),
      ).toBe(true);
    }
  });

  it("sizes needs the clothing size and the shoe size", () => {
    expect(item(modeling({ clothingSize: null }), "MODELING", "sizes")).toBe(
      false,
    );
    expect(item(modeling({ shoeSizeEu: null }), "MODELING", "sizes")).toBe(
      false,
    );
  });

  it(`digitals needs ${READINESS_DIGITALS_MIN} active DIGITALS photos`, () => {
    expect(
      item(modeling({ digitalsPhotoCount: 3 }), "MODELING", "digitals"),
    ).toBe(false);
    expect(
      item(modeling({ digitalsPhotoCount: 4 }), "MODELING", "digitals"),
    ).toBe(true);
  });

  it.each(["chestCm", "waistCm", "hipsCm"] as const)(
    "measurements needs all three (%s missing)",
    (field) => {
      expect(
        item(modeling({ [field]: null }), "MODELING", "measurements"),
      ).toBe(false);
    },
  );
});

describe("readyTabsOf", () => {
  it("keeps the ready tabs in tab order", () => {
    expect(readyTabsOf(computeReadiness(complete()))).toEqual([
      "ACTING",
      "COMMERCIAL",
      "MODELING",
    ]);
    expect(
      readyTabsOf(computeReadiness(complete({ naturalPhotoCount: 2 }))),
    ).toEqual(["ACTING", "MODELING"]);
    expect(readyTabsOf([])).toEqual([]);
  });
});

describe("tabReadyOf", () => {
  it("has a key per tab of the talent and no other", () => {
    expect(tabReadyOf(["ACTOR", "MODEL"], ["MODELING"])).toEqual({
      ACTING: false,
      MODELING: true,
    });
    expect(tabReadyOf(["COMMERCIAL_TALENT"], [])).toEqual({
      COMMERCIAL: false,
    });
    expect(tabReadyOf(["CONTENT_CREATOR"], ["ACTING"])).toEqual({});
  });

  it("reads a row without stored readiness as ready for nothing", () => {
    expect(tabReadyOf(["ACTOR"], undefined)).toEqual({ ACTING: false });
    expect(tabReadyOf(["ACTOR"], null)).toEqual({ ACTING: false });
  });
});

describe("roleMatchedTabs / notReadyForRole", () => {
  it("reaches the talent's tab through the shared categories rule", () => {
    expect(roleMatchedTabs(["ACTOR"], ["ACTOR", "FASHION_MODEL"])).toEqual([
      "ACTING",
    ]);
    // A MODEL role reaches every modeling kind, and a kind reaches MODEL.
    expect(roleMatchedTabs(["MODEL"], ["BEAUTY_MODEL"])).toEqual(["MODELING"]);
    expect(roleMatchedTabs(["FASHION_MODEL"], ["MODEL"])).toEqual(["MODELING"]);
    // The five types: two different kinds both read as Model, and EXTRA
    // reads as ACTOR.
    expect(roleMatchedTabs(["FASHION_MODEL"], ["BEAUTY_MODEL"])).toEqual([
      "MODELING",
    ]);
    expect(roleMatchedTabs(["EXTRA"], ["ACTOR"])).toEqual(["ACTING"]);
    expect(roleMatchedTabs(["ACTOR"], ["EXTRA"])).toEqual(["ACTING"]);
    // A category without a tab reaches nothing.
    expect(roleMatchedTabs(["CONTENT_CREATOR"], ["CONTENT_CREATOR"])).toEqual(
      [],
    );
  });

  it("is not ready only when it holds a reached tab and is ready for none", () => {
    expect(notReadyForRole(["ACTOR"], ["ACTOR"], [])).toBe(true);
    expect(notReadyForRole(["ACTOR"], ["ACTOR"], ["ACTING"])).toBe(false);
    expect(notReadyForRole(["ACTOR"], ["ACTOR", "MODEL"], ["MODELING"])).toBe(
      true,
    );
    // One ready tab among those the role reaches is enough.
    expect(
      notReadyForRole(
        ["ACTOR", "MODEL"],
        ["ACTOR", "FASHION_MODEL"],
        ["MODELING"],
      ),
    ).toBe(false);
    // No tab on the role, or none the talent holds: never "not ready".
    expect(notReadyForRole(["CONTENT_CREATOR"], ["CONTENT_CREATOR"], [])).toBe(
      false,
    );
    expect(notReadyForRole(["ACTOR"], ["COMMERCIAL_TALENT"], [])).toBe(false);
    // Unknown readiness never counts as not ready.
    expect(notReadyForRole(["ACTOR"], ["ACTOR"], undefined)).toBe(false);
  });
});
