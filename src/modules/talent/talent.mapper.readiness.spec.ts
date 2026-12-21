import type { MediaAsset } from "@prisma/client";

import { TalentPublicView, TalentSearchRow } from "@shared";

import {
  toTalentPublicView,
  toTalentSearchRow,
  type TalentWithMedia,
} from "./talent.mapper";

// =============================================================================
// Talent profile phase (B4) — readiness on the views: the owner's live
// `readiness` and `sectionsSavedAt`, `tabReady` (from the stored readyTabs)
// for producers and admins and on search rows, nothing on the PUBLIC view.
// =============================================================================

const STAMP = "2026-12-19T10:00:00.000Z";

function photo(shotType: string, i: number): MediaAsset {
  return {
    id: `m-${shotType}-${i}`,
    talentId: "t1",
    kind: "IMAGE",
    url: `https://media/${shotType}-${i}.jpg`,
    thumbUrl: null,
    durationMs: null,
    sizeBytes: 1024,
    mimeType: "image/jpeg",
    isPrimary: i === 0 && shotType === "NATURAL",
    isShowreel: false,
    isIntro: false,
    dialect: null,
    position: i,
    shotType,
    capturedAt: null,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    deletedAt: null,
  } as MediaAsset;
}

function talent(overrides: Record<string, unknown> = {}): TalentWithMedia {
  return {
    id: "t1",
    userId: "u1",
    displayName: "Mona",
    dob: new Date("1997-06-12T00:00:00Z"),
    gender: "FEMALE",
    city: "Cairo",
    governorate: "Cairo",
    categories: ["COMMERCIAL_TALENT", "MODEL"],
    skills: [],
    languages: [],
    dialects: [],
    heightCm: null,
    bio: null,
    hideAge: false,
    isMinor: false,
    visibility: "PUBLIC",
    locationPrecision: "CITY",
    blockedProducers: [],
    completeness: 50,
    openToTravel: false,
    ratingCount: 0,
    ratingAvg: null,
    fears: [],
    lookChanges: [],
    sectionsSavedAt: {
      lookChanges: STAMP,
      recentBrands: STAMP,
      notOpenTo: STAMP,
      stray: STAMP,
    },
    readyTabs: ["COMMERCIAL"],
    lastActiveAt: new Date("2026-12-18T00:00:00Z"),
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
    mediaAssets: [0, 1, 2].map((i) => photo("NATURAL", i)),
    ...overrides,
  } as unknown as TalentWithMedia;
}

describe("toTalentPublicView — owner readiness (B4)", () => {
  it("carries live readiness for the talent's tabs, in tab order", () => {
    const view = toTalentPublicView(talent(), {
      audience: "OWNER",
      creditCount: 0,
    });
    const parsed = TalentPublicView.safeParse(view);
    expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
    expect(view.readiness).toEqual([
      {
        tab: "COMMERCIAL",
        ready: true,
        done: 4,
        total: 4,
        items: [
          { key: "natural_photos", done: true },
          { key: "look_changes", done: true },
          { key: "recent_brands", done: true },
          { key: "not_open_to", done: true },
        ],
      },
      {
        tab: "MODELING",
        ready: false,
        done: 0,
        total: 4,
        items: [
          { key: "model_kind", done: false },
          { key: "sizes", done: false },
          { key: "digitals", done: false },
          { key: "measurements", done: false },
        ],
      },
    ]);
    expect(view).not.toHaveProperty("tabReady");
  });

  it("computes from the row, not the stored copy", () => {
    const view = toTalentPublicView(
      talent({ mediaAssets: [photo("NATURAL", 0)], readyTabs: ["COMMERCIAL"] }),
      { audience: "OWNER", creditCount: 0 },
    );
    expect(view.readiness?.[0]).toMatchObject({
      tab: "COMMERCIAL",
      ready: false,
    });
  });

  it("shows the owner the known section stamps only", () => {
    const view = toTalentPublicView(talent(), {
      audience: "OWNER",
      creditCount: 0,
    });
    expect(view.sectionsSavedAt).toEqual({
      lookChanges: STAMP,
      recentBrands: STAMP,
      notOpenTo: STAMP,
    });
    expect(
      toTalentPublicView(talent({ sectionsSavedAt: {} }), {
        audience: "OWNER",
        creditCount: 0,
      }).sectionsSavedAt,
    ).toEqual({});
  });

  it("gives an empty list to a talent whose categories open no tab", () => {
    const view = toTalentPublicView(
      talent({ categories: ["CONTENT_CREATOR"] }),
      { audience: "OWNER", creditCount: 3 },
    );
    expect(view.readiness).toEqual([]);
  });
});

describe("toTalentPublicView — tabReady per audience (B4)", () => {
  it("gives CASTING the stored readiness for the talent's tabs only", () => {
    const view = toTalentPublicView(talent(), { audience: "CASTING" });
    expect(view.tabReady).toEqual({ COMMERCIAL: true, MODELING: false });
    expect(view).not.toHaveProperty("readiness");
    expect(view).not.toHaveProperty("sectionsSavedAt");
  });

  it("reads the stored copy, whatever the row's media say", () => {
    const view = toTalentPublicView(talent({ readyTabs: [] }), {
      audience: "CASTING",
    });
    expect(view.tabReady).toEqual({ COMMERCIAL: false, MODELING: false });
  });

  it("gives PUBLIC none of the readiness keys", () => {
    const view = toTalentPublicView(talent(), { audience: "PUBLIC" });
    for (const key of ["tabReady", "readiness", "sectionsSavedAt"]) {
      expect(key in view).toBe(false);
    }
  });
});

describe("toTalentSearchRow — tabReady (B4)", () => {
  it("has one key per tab of the talent", () => {
    const row = toTalentSearchRow(talent());
    expect(TalentSearchRow.safeParse(row).success).toBe(true);
    expect(row.tabReady).toEqual({ COMMERCIAL: true, MODELING: false });
  });

  it("is an empty object for a talent without tabs, and ready for nothing without readyTabs", () => {
    expect(
      toTalentSearchRow(talent({ categories: ["VOICE_OVER"] })).tabReady,
    ).toEqual({});
    expect(
      toTalentSearchRow(talent({ readyTabs: undefined })).tabReady,
    ).toEqual({ COMMERCIAL: false, MODELING: false });
  });
});
