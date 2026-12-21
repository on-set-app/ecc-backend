import type { MediaAsset } from "@prisma/client";

import { TalentPublicView } from "@shared";

import { toTalentPublicView, type TalentWithMedia } from "./talent.mapper";

// =============================================================================
// Talent profile phase (B1) — who sees the new talent data
// (contract "Profile read"). The clock is injected: 2026-12-19 12:00 Cairo.
// =============================================================================

const NOW = new Date("2026-12-19T10:00:00.000Z");

type Opts = Parameters<typeof toTalentPublicView>[1];

const AUDIENCES: ReadonlyArray<[string, Opts]> = [
  ["owner", { audience: "OWNER" }],
  ["verified producer", { audience: "CASTING", revealWeight: true }],
  ["unverified producer", { audience: "CASTING" }],
  ["public", { audience: "PUBLIC" }],
];

function talent(overrides: Record<string, unknown> = {}): TalentWithMedia {
  return {
    id: "t1",
    userId: "u1",
    displayName: "Mona",
    dob: new Date("1995-06-12T00:00:00Z"),
    gender: "FEMALE",
    city: "Cairo",
    governorate: "Cairo",
    categories: ["ACTOR", "COMMERCIAL_TALENT"],
    skills: [],
    skillsDetailed: [],
    socialLinks: [],
    languages: ["Arabic"],
    dialects: ["EGYPTIAN"],
    fears: [],
    lookChanges: [],
    blockedProducers: [],
    dismissedPrompts: [],
    heightCm: 168,
    weightKg: 60,
    hideAge: false,
    isMinor: false,
    visibility: "PUBLIC",
    locationPrecision: "CITY",
    completeness: 50,
    openToTravel: false,
    ratingCount: 0,
    lastActiveAt: new Date("2026-12-18T00:00:00Z"),
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    deletedAt: null,
    hiddenAt: null,
    playingAgeMin: 22,
    playingAgeMax: 30,
    training: [
      { title: "Acting workshop", place: "Studio Misr", year: 2024 },
      { title: "Voice class", place: null, year: null },
    ],
    recentBrands: [
      // This month, brand shown.
      {
        category: "TELECOM",
        month: "2026-12",
        brand: "Nile Mobile",
        showBrand: true,
      },
      // 12 months back (still in the window), brand hidden.
      {
        category: "BANKING",
        month: "2025-12",
        brand: "Cairo Bank",
        showBrand: false,
      },
      // 13 months back: owner only.
      {
        category: "CARS",
        month: "2025-11",
        brand: "Old Motors",
        showBrand: true,
      },
      // No brand typed.
      {
        category: "FOOD_DRINKS",
        month: "2026-06",
        brand: null,
        showBrand: false,
      },
    ],
    notOpenTo: ["مايوه", "مشاهد تدخين"],
    chestCm: 88,
    waistCm: 66,
    hipsCm: 92,
    availabilityStatus: "OPEN",
    busyUntil: null,
    mediaAssets: [] as MediaAsset[],
    ...overrides,
  } as unknown as TalentWithMedia;
}

function view(t: TalentWithMedia, opts: Opts): TalentPublicView {
  return toTalentPublicView(t, { ...opts, now: NOW });
}

describe("toTalentPublicView — B1 keys every audience sees", () => {
  it.each(AUDIENCES)("%s: playing age, training, notOpenTo", (_, opts) => {
    const v = view(talent(), opts);
    expect(v.playingAgeMin).toBe(22);
    expect(v.playingAgeMax).toBe(30);
    expect(v.training).toEqual([
      { title: "Acting workshop", place: "Studio Misr", year: 2024 },
      { title: "Voice class", place: null, year: null },
    ]);
    expect(v.notOpenTo).toEqual(["مايوه", "مشاهد تدخين"]);
    expect(v).toHaveProperty("availabilityStatus", "OPEN");
    expect(v).toHaveProperty("busyUntil", null);
    // The whole view still satisfies the shared schema.
    expect(TalentPublicView.safeParse(v).success).toBe(true);
  });

  it.each(AUDIENCES)(
    "%s: defaults for a talent who never set them",
    (_, opts) => {
      const v = view(
        talent({
          playingAgeMin: null,
          playingAgeMax: null,
          training: [],
          recentBrands: [],
          notOpenTo: [],
          chestCm: null,
          waistCm: null,
          hipsCm: null,
        }),
        opts,
      );
      expect(v).toMatchObject({
        playingAgeMin: null,
        playingAgeMax: null,
        training: [],
        recentBrands: [],
        notOpenTo: [],
        chestCm: null,
        waistCm: null,
        hipsCm: null,
        availabilityStatus: "OPEN",
        busyUntil: null,
      });
    },
  );

  it("tolerates a row from before the columns existed", () => {
    const old = talent();
    for (const key of [
      "playingAgeMin",
      "playingAgeMax",
      "training",
      "recentBrands",
      "notOpenTo",
      "chestCm",
      "waistCm",
      "hipsCm",
      "availabilityStatus",
      "busyUntil",
    ]) {
      delete (old as unknown as Record<string, unknown>)[key];
    }
    for (const [, opts] of AUDIENCES) {
      expect(view(old, opts)).toMatchObject({
        training: [],
        recentBrands: [],
        notOpenTo: [],
        availabilityStatus: "OPEN",
        busyUntil: null,
      });
    }
  });
});

describe("toTalentPublicView — recentBrands per audience", () => {
  it("gives the owner the last 12 months too, with showBrand", () => {
    // 2025-11 has aged out: the owner no longer sees it either, so the list
    // the app sends back never carries it.
    expect(view(talent(), { audience: "OWNER" }).recentBrands).toEqual([
      {
        category: "TELECOM",
        month: "2026-12",
        brand: "Nile Mobile",
        showBrand: true,
      },
      {
        category: "BANKING",
        month: "2025-12",
        brand: "Cairo Bank",
        showBrand: false,
      },
      {
        category: "FOOD_DRINKS",
        month: "2026-06",
        brand: null,
        showBrand: false,
      },
    ]);
  });

  it.each(AUDIENCES.slice(1))(
    "%s: last 12 months only, brand only where shown, no showBrand key",
    (_, opts) => {
      const brands = view(talent(), opts).recentBrands ?? [];
      expect(brands).toEqual([
        { category: "TELECOM", month: "2026-12", brand: "Nile Mobile" },
        { category: "BANKING", month: "2025-12", brand: null },
        { category: "FOOD_DRINKS", month: "2026-06", brand: null },
      ]);
      for (const entry of brands) {
        expect(entry).not.toHaveProperty("showBrand");
        expect(entry).toHaveProperty("brand");
      }
    },
  );

  it("moves the window on the Cairo calendar", () => {
    // 2026-11-30 22:30 UTC is 2026-12-01 in Cairo: 2025-11 has left the
    // window, 2025-12 is still in it.
    const at = new Date("2026-11-30T22:30:00.000Z");
    const t = talent({
      recentBrands: [
        { category: "TECH", month: "2025-11", brand: "A", showBrand: true },
        { category: "TECH", month: "2025-12", brand: "B", showBrand: true },
      ],
    });
    expect(
      toTalentPublicView(t, { audience: "PUBLIC", now: at }).recentBrands,
    ).toEqual([{ category: "TECH", month: "2025-12", brand: "B" }]);
  });
});

describe("toTalentPublicView — chest / waist / hips follow weightKg", () => {
  it.each([
    ["owner", { audience: "OWNER" } as Opts, true],
    [
      "verified producer / admin",
      { audience: "CASTING", revealWeight: true } as Opts,
      true,
    ],
    ["unverified producer", { audience: "CASTING" } as Opts, false],
    [
      "public, even with revealWeight",
      { audience: "PUBLIC", revealWeight: true } as Opts,
      false,
    ],
  ])("%s", (_, opts, sees) => {
    const v = view(talent(), opts);
    for (const key of ["chestCm", "waistCm", "hipsCm"] as const) {
      // Present for every audience: null when not revealed.
      expect(v).toHaveProperty(key);
    }
    expect([v.chestCm, v.waistCm, v.hipsCm]).toEqual(
      sees ? [88, 66, 92] : [null, null, null],
    );
    expect(v.weightKg).toBe(sees ? 60 : null);
  });
});

// UX phase B3a: an old value (stored as an old build sent it) reads on the
// new list as the mapping table maps it; availableFrom reads OPEN once its
// day has come, and busyUntil is the day before it for old builds.
describe("toTalentPublicView — effective availability", () => {
  const busy = (day: string): TalentWithMedia =>
    talent({
      availabilityStatus: "BUSY",
      busyUntil: new Date(`${day}T00:00:00.000Z`),
    });
  const from = (status: string, day: string | null): TalentWithMedia =>
    talent({
      availabilityStatus: status,
      availableFrom: day === null ? null : new Date(`${day}T00:00:00.000Z`),
    });

  it.each(AUDIENCES)(
    "%s: a legacy BUSY reads NOT_AVAILABLE from the next day",
    (_, opts) => {
      expect(view(busy("2026-12-25"), opts)).toMatchObject({
        availabilityStatus: "NOT_AVAILABLE",
        availableFrom: "2026-12-26",
        busyUntil: "2026-12-25",
      });
      // The last day itself is still busy.
      expect(view(busy("2026-12-19"), opts)).toMatchObject({
        availabilityStatus: "NOT_AVAILABLE",
        availableFrom: "2026-12-20",
        busyUntil: "2026-12-19",
      });
    },
  );

  it.each(AUDIENCES)(
    "%s: an expired legacy BUSY reads OPEN with no day",
    (_, opts) => {
      expect(view(busy("2026-12-18"), opts)).toMatchObject({
        availabilityStatus: "OPEN",
        availableFrom: null,
        busyUntil: null,
      });
    },
  );

  it("expires on the Cairo calendar, not UTC", () => {
    // 2026-12-18 22:30 UTC is already 2026-12-19 in Cairo.
    const at = new Date("2026-12-18T22:30:00.000Z");
    expect(
      toTalentPublicView(busy("2026-12-18"), { audience: "PUBLIC", now: at }),
    ).toMatchObject({ availabilityStatus: "OPEN", busyUntil: null });
    expect(
      toTalentPublicView(from("NOT_AVAILABLE", "2026-12-19"), {
        audience: "PUBLIC",
        now: at,
      }),
    ).toMatchObject({ availabilityStatus: "OPEN", availableFrom: null });
  });

  it("reads a legacy NOT_LOOKING as NOT_AVAILABLE with no day", () => {
    expect(
      view(talent({ availabilityStatus: "NOT_LOOKING" }), {
        audience: "PUBLIC",
      }),
    ).toMatchObject({
      availabilityStatus: "NOT_AVAILABLE",
      availableFrom: null,
      busyUntil: null,
    });
  });

  it.each(AUDIENCES)(
    "%s: LIMITED and NOT_AVAILABLE carry their day, busyUntil the day before",
    (_, opts) => {
      for (const status of ["LIMITED", "NOT_AVAILABLE"]) {
        expect(view(from(status, "2027-01-10"), opts)).toMatchObject({
          availabilityStatus: status,
          availableFrom: "2027-01-10",
          busyUntil: "2027-01-09",
        });
        expect(view(from(status, null), opts)).toMatchObject({
          availabilityStatus: status,
          availableFrom: null,
          busyUntil: null,
        });
      }
    },
  );

  it("reads OPEN once the availableFrom day has come", () => {
    for (const status of ["LIMITED", "NOT_AVAILABLE"]) {
      for (const day of ["2026-12-19", "2026-12-01"]) {
        expect(view(from(status, day), { audience: "PUBLIC" })).toMatchObject({
          availabilityStatus: "OPEN",
          availableFrom: null,
          busyUntil: null,
        });
      }
    }
  });
});

// UX phase B3a: legacy values the previous API revision may still write
// during the rollout read as the migration maps them.
describe("toTalentPublicView — the value lists on the wire (UX phase B3a)", () => {
  it.each(AUDIENCES)(
    "%s: gender keeps the list shipped builds know; genderIdentity the new one",
    (_, opts) => {
      for (const [stored, gender, genderIdentity] of [
        ["MALE", "MALE", "MALE"],
        ["OTHER", "OTHER", "PREFER_NOT_TO_SAY"],
        ["NON_BINARY", "OTHER", "NON_BINARY"],
        ["PREFER_NOT_TO_SAY", "OTHER", "PREFER_NOT_TO_SAY"],
      ] as const) {
        const v = view(talent({ gender: stored }), opts);
        expect([v.gender, v.genderIdentity]).toEqual([gender, genderIdentity]);
      }
    },
  );

  it.each(AUDIENCES)(
    "%s: travel INTERNATIONAL stays as stored (shipped builds know it)",
    (_, opts) => {
      expect(
        view(talent({ travelReadiness: "INTERNATIONAL" }), opts)
          .travelReadiness,
      ).toBe("INTERNATIONAL");
    },
  );

  it("gives the owner visibility as stored, APPLICATIONS_ONLY included", () => {
    for (const visibility of [
      "APPLICATIONS_ONLY",
      "VERIFIED_PRODUCERS",
    ] as const) {
      expect(
        view(talent({ visibility }), { audience: "OWNER" }).visibility,
      ).toBe(visibility);
    }
  });

  it.each(AUDIENCES)(
    "%s: the selected governorates and build reach every audience",
    (_, opts) => {
      const v = view(
        talent({
          travelReadiness: "SELECTED_GOVERNORATES",
          travelGovernorates: ["Alexandria", "Giza"],
          build: "ATHLETIC",
        }),
        opts,
      );
      expect(v.travelReadiness).toBe("SELECTED_GOVERNORATES");
      expect(v.travelGovernorates).toEqual(["Alexandria", "Giza"]);
      expect(v.build).toBe("ATHLETIC");
    },
  );

  it("parses against the shared schema with every new value", () => {
    const v = view(
      talent({
        gender: "NON_BINARY",
        availabilityStatus: "LIMITED",
        availableFrom: new Date("2027-01-10T00:00:00.000Z"),
        travelReadiness: "SELECTED_GOVERNORATES",
        travelGovernorates: ["Luxor"],
        build: "SLIM",
        visibility: "VERIFIED_PRODUCERS",
        eyeColor: "BLACK",
        hairColor: "DARK_BROWN",
      }),
      { audience: "OWNER" },
    );
    expect(TalentPublicView.parse(v)).toEqual(v);
  });
});

describe("toTalentPublicView — bad historical JSON degrades to []", () => {
  it.each([
    ["not an array", { title: "x" }],
    ["a string", "workshop"],
    ["an entry missing its title", [{ place: "Cairo", year: 2020 }]],
    ["a wrong type", [{ title: 5, place: null, year: null }]],
  ])("training: %s", (_, training) => {
    for (const [, opts] of AUDIENCES) {
      expect(view(talent({ training }), opts).training).toEqual([]);
    }
  });

  it.each([
    ["not an array", { category: "TECH" }],
    [
      "an unknown category",
      [{ category: "SPORTS", month: "2026-12", brand: null, showBrand: false }],
    ],
    [
      "a malformed month",
      [{ category: "TECH", month: "Dec 2026", brand: null, showBrand: false }],
    ],
    [
      "a missing showBrand",
      [{ category: "TECH", month: "2026-12", brand: "X" }],
    ],
  ])("recentBrands: %s", (_, recentBrands) => {
    for (const [, opts] of AUDIENCES) {
      expect(view(talent({ recentBrands }), opts).recentBrands).toEqual([]);
    }
  });

  it("drops keys the stored JSON should not carry", () => {
    const v = view(
      talent({
        training: [{ title: "T", place: null, year: null, secret: "x" }],
      }),
      { audience: "PUBLIC" },
    );
    expect(v.training).toEqual([{ title: "T", place: null, year: null }]);
  });
});
