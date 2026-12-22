import type { MediaAsset } from "@prisma/client";

import { TalentPublicView, TalentSearchRow } from "@shared";

import {
  toBlockedProducerView,
  toTalentPublicView,
  toTalentSearchRow,
  type TalentWithMedia,
} from "./talent.mapper";

function image(overrides: Partial<MediaAsset> = {}): MediaAsset {
  return {
    id: "m1",
    talentId: "t1",
    kind: "IMAGE",
    url: "https://media/headshot.jpg",
    thumbUrl: null,
    durationMs: null,
    sizeBytes: 1024,
    mimeType: "image/jpeg",
    isPrimary: true,
    isShowreel: false,
    isIntro: false,
    dialect: null,
    position: 0,
    shotType: null,
    capturedAt: null,
    createdAt: new Date("2026-04-18T00:00:00Z"),
    deletedAt: null,
    ...overrides,
  };
}

function audio(name: string, overrides: Partial<MediaAsset> = {}): MediaAsset {
  return {
    id: `audio-${name}`,
    talentId: "t1",
    kind: "AUDIO",
    url: `https://media/voice-${name.toLowerCase()}.mp3`,
    thumbUrl: null,
    durationMs: 12000,
    sizeBytes: 200_000,
    mimeType: "audio/mpeg",
    isPrimary: false,
    isShowreel: false,
    isIntro: false,
    // UX phase B3b: a voice sample has none; a retired sample had one.
    dialect: null,
    position: 0,
    shotType: null,
    capturedAt: null,
    createdAt: new Date("2026-04-19T00:00:00Z"),
    deletedAt: null,
    ...overrides,
  };
}

function talent(mediaAssets: MediaAsset[]): TalentWithMedia {
  return {
    id: "t1",
    userId: "u1",
    displayName: "Mario T",
    dob: new Date("1995-06-12T00:00:00Z"),
    gender: "MALE",
    city: "Cairo",
    governorate: "Cairo",
    categories: ["ACTOR"],
    skills: [],
    languages: ["Arabic"],
    dialects: ["EGYPTIAN"],
    heightCm: null,
    bio: null,
    hideAge: false,
    isMinor: false,
    visibility: "PUBLIC",
    locationPrecision: "CITY",
    blockedProducers: [],
    completeness: 50,
    openToTravel: false,
    lastActiveAt: new Date("2026-05-01T00:00:00Z"),
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
    mediaAssets,
  } as unknown as TalentWithMedia;
}

describe("toTalentPublicView — voice sample (UX phase B3b)", () => {
  it("keeps AUDIO out of the gallery and gives the newest live one as voiceSample", () => {
    const view = toTalentPublicView(
      talent([
        image(),
        audio("EGYPTIAN"),
        audio("LEVANTINE", { createdAt: new Date("2026-04-20T00:00:00Z") }),
        audio("GULF", {
          createdAt: new Date("2026-04-21T00:00:00Z"),
          deletedAt: new Date("2026-04-22T00:00:00Z"),
        }),
      ]),
    );
    expect(view).not.toHaveProperty("voiceSamples");
    expect(view.media.map((m) => m.kind)).toEqual(["IMAGE"]);
    expect(view.primaryPhotoUrl).toBe("https://media/headshot.jpg");
    expect(view.voiceSample).toMatchObject({
      id: "audio-LEVANTINE",
      kind: "AUDIO",
      url: "https://media/voice-levantine.mp3",
      durationMs: 12000,
      isPrimary: false,
    });
    expect(view.voiceSample).not.toHaveProperty("dialect");
  });

  it("is null without a live voice sample", () => {
    expect(toTalentPublicView(talent([image()])).voiceSample).toBeNull();
    expect(
      toTalentPublicView(
        talent([image(), audio("EGYPTIAN", { deletedAt: new Date() })]),
      ).voiceSample,
    ).toBeNull();
  });

  it("never gives a retired dialect sample as the voice sample", () => {
    const legacy = audio("LEGACY", {
      dialect: "EGYPTIAN",
      createdAt: new Date("2026-04-25T00:00:00Z"),
    });
    expect(
      toTalentPublicView(talent([image(), legacy])).voiceSample,
    ).toBeNull();
    const view = toTalentPublicView(talent([image(), audio("VOICE"), legacy]));
    expect(view.voiceSample?.id).toBe("audio-VOICE");
    expect(view.media.map((m) => m.kind)).toEqual(["IMAGE"]);
  });

  it.each(["OWNER", "CASTING", "PUBLIC"] as const)(
    "goes to %s, like the gallery",
    (audience) => {
      const view = toTalentPublicView(talent([image(), audio("EGYPTIAN")]), {
        audience,
      });
      expect(view.voiceSample?.id).toBe("audio-EGYPTIAN");
    },
  );

  it("never carries a dialect on a gallery asset", () => {
    const view = toTalentPublicView(talent([image()]));
    expect(view.media[0]).not.toHaveProperty("dialect");
  });
});

describe("toTalentPublicView — media gallery", () => {
  it("orders media by position, tie-broken by createdAt", () => {
    const view = toTalentPublicView(
      talent([
        image({ id: "b", position: 1 }),
        image({ id: "a", position: 0 }),
        image({
          id: "c",
          position: 1,
          createdAt: new Date("2026-04-17T00:00:00Z"), // older than b
        }),
      ]),
    );
    expect(view.media.map((m) => m.id)).toEqual(["a", "c", "b"]);
  });

  it("excludes AUDIO and soft-deleted assets from media", () => {
    const view = toTalentPublicView(
      talent([
        image({ id: "img" }),
        audio("EGYPTIAN"),
        image({ id: "gone", deletedAt: new Date() }),
      ]),
    );
    expect(view.media.map((m) => m.id)).toEqual(["img"]);
  });

  it("includes VIDEO assets with their thumbUrl and duration", () => {
    const view = toTalentPublicView(
      talent([
        image({
          id: "v1",
          kind: "VIDEO",
          url: "https://media/reel.mp4",
          thumbUrl: "https://media/reel-poster.jpg",
          durationMs: 30_000,
          isPrimary: false,
          position: 1,
        }),
      ]),
    );
    expect(view.media[0]).toMatchObject({
      kind: "VIDEO",
      thumbUrl: "https://media/reel-poster.jpg",
      durationMs: 30_000,
    });
  });

  it("returns media: [] when mediaAssets is undefined (create path)", () => {
    const t = talent([]);
    const bare = { ...t, mediaAssets: undefined } as TalentWithMedia;
    const view = toTalentPublicView(bare);
    expect(view.media).toEqual([]);
  });
});

describe("toTalentPublicView — socialLinks + openToTravel", () => {
  it("surfaces openToTravel", () => {
    const t = talent([]);
    const traveller = { ...t, openToTravel: true } as TalentWithMedia;
    expect(toTalentPublicView(traveller).openToTravel).toBe(true);
    expect(toTalentPublicView(t).openToTravel).toBe(false);
  });

  it("passes through a valid socialLinks jsonb array in stored order", () => {
    const t = talent([]);
    const links = [
      { platform: "TIKTOK", url: "https://tiktok.com/@mario" },
      { platform: "INSTAGRAM", url: "https://instagram.com/mario" },
    ];
    const withLinks = {
      ...t,
      socialLinks: links,
    } as unknown as TalentWithMedia;
    expect(
      toTalentPublicView(withLinks, { audience: "OWNER" }).socialLinks,
    ).toEqual(links);
  });

  it("keeps socialLinks (contact) from casting and public audiences unless revealed", () => {
    const links = [{ platform: "TIKTOK", url: "https://tiktok.com/@mario" }];
    const withLinks = {
      ...talent([]),
      socialLinks: links,
      weightKg: 70,
    } as unknown as TalentWithMedia;
    expect(toTalentPublicView(withLinks).socialLinks).toEqual([]);
    expect(
      toTalentPublicView(withLinks, {
        audience: "CASTING",
        revealContact: true,
      }).socialLinks,
    ).toEqual(links);
    const pub = toTalentPublicView(withLinks, {
      audience: "PUBLIC",
      revealContact: true,
    });
    expect(pub.socialLinks).toEqual([]);
    expect(pub.weightKg).toBeNull();
  });

  // The producer invite sheet marks roles whose gender doesn't match the
  // talent, so every audience carries it (it is not a health field).
  it("carries gender to every audience", () => {
    const t = talent([]);
    for (const audience of ["OWNER", "CASTING", "PUBLIC"] as const) {
      expect(toTalentPublicView(t, { audience }).gender).toBe("MALE");
    }
  });

  // The talent's own Blocked list needs the ids; a producer must never
  // learn who else a talent blocked, so the key is absent off the owner.
  it("gives blockedProducerIds to the owner only", () => {
    const t = { ...talent([]), blockedProducers: ["p1", "p2"] };
    expect(
      toTalentPublicView(t, { audience: "OWNER" }).blockedProducerIds,
    ).toEqual(["p1", "p2"]);
    expect(
      toTalentPublicView(t, { viewerIsOwner: true }).blockedProducerIds,
    ).toEqual(["p1", "p2"]);
    for (const audience of ["CASTING", "PUBLIC"] as const) {
      const view = toTalentPublicView(t, { audience, revealContact: true });
      expect(view).not.toHaveProperty("blockedProducerIds");
    }
  });

  // Round 4 set 3 (§1.3): the one-time prompts are the talent's own; the
  // key is absent off the owner view, like blockedProducerIds.
  it("gives pendingPrompts to the owner only", () => {
    const t = {
      ...talent([]),
      categories: ["MODEL"],
      dismissedPrompts: [],
      voiceActingBackFlaggedAt: new Date("2026-12-16T10:00:00Z"),
    } as unknown as TalentWithMedia;
    expect(toTalentPublicView(t, { audience: "OWNER" }).pendingPrompts).toEqual(
      ["MODELING_KIND", "VOICE_ACTING_BACK"],
    );
    expect(
      toTalentPublicView(talent([]), { viewerIsOwner: true }).pendingPrompts,
    ).toEqual([]);
    for (const audience of ["CASTING", "PUBLIC"] as const) {
      const view = toTalentPublicView(t, { audience, revealContact: true });
      expect(view).not.toHaveProperty("pendingPrompts");
    }
  });

  // P-10 opens on the current choice; nobody else learns the setting.
  it("gives visibility to the owner only", () => {
    const t = { ...talent([]), visibility: "VERIFIED_PRODUCERS" as const };
    expect(toTalentPublicView(t, { audience: "OWNER" }).visibility).toBe(
      "VERIFIED_PRODUCERS",
    );
    for (const audience of ["CASTING", "PUBLIC"] as const) {
      const view = toTalentPublicView(t, { audience, revealContact: true });
      expect(view).not.toHaveProperty("visibility");
    }
  });

  // P-10 switches open on the stored settings; nobody else learns them.
  it("gives the privacy settings to the owner only", () => {
    const t = {
      ...talent([]),
      hideAge: true,
      locationPrecision: "GOVERNORATE" as const,
    };
    const owner = toTalentPublicView(t, { audience: "OWNER" });
    expect(owner.hideAge).toBe(true);
    expect(owner.ageAlwaysHidden).toBe(false);
    expect(owner.locationPrecision).toBe("GOVERNORATE");
    for (const audience of ["CASTING", "PUBLIC"] as const) {
      const view = toTalentPublicView(t, { audience, revealContact: true });
      expect(view).not.toHaveProperty("hideAge");
      expect(view).not.toHaveProperty("ageAlwaysHidden");
      expect(view).not.toHaveProperty("locationPrecision");
      expect(view.age).toBeNull();
      expect(view.city).toBeNull();
    }
  });

  it("tells the owner a minor's age is always hidden", () => {
    const t = { ...talent([]), isMinor: true };
    const owner = toTalentPublicView(t, { audience: "OWNER" });
    expect(owner.hideAge).toBe(false);
    expect(owner.ageAlwaysHidden).toBe(true);
    expect(owner.age).toBeNull();
  });

  it("degrades malformed socialLinks jsonb to [] instead of throwing", () => {
    const t = talent([]);
    for (const bad of [
      "not-an-array",
      [{ platform: "MYSPACE", url: "x" }],
      42,
    ]) {
      const broken = { ...t, socialLinks: bad } as unknown as TalentWithMedia;
      expect(toTalentPublicView(broken).socialLinks).toEqual([]);
    }
  });
});

describe("toTalentPublicView — missingItems (completeness v2)", () => {
  it("emits unfilled keys ordered weight desc then table order", () => {
    // Fixture fills: display_name, categories, languages; media adds a
    // primary IMAGE (untyped) → primary_photo. Everything else is missing.
    const view = toTalentPublicView(talent([image()]), {
      audience: "OWNER",
    });
    expect(view.missingItems).toEqual([
      "bio",
      "skills",
      "headshot",
      "showreel",
      "attributes",
      "height",
      "full_body",
      "profile_shot",
      "three_quarter",
      "digitals",
      "social_links",
    ]);
  });

  it("drops typed-slot keys as matching active images arrive and showreel with a flagged video", () => {
    const view = toTalentPublicView(
      talent([
        image({ id: "h", shotType: "HEADSHOT" }),
        image({
          id: "reel",
          kind: "VIDEO",
          isPrimary: false,
          isShowreel: true,
          position: 1,
        }),
      ]),
      { audience: "OWNER" },
    );
    expect(view.missingItems).not.toContain("headshot");
    expect(view.missingItems).not.toContain("showreel");
    expect(view.missingItems).not.toContain("primary_photo");
  });

  it("ignores soft-deleted assets when computing missingItems", () => {
    const view = toTalentPublicView(
      talent([image({ shotType: "HEADSHOT", deletedAt: new Date() })]),
      { audience: "OWNER" },
    );
    expect(view.missingItems).toContain("headshot");
    expect(view.missingItems).toContain("primary_photo");
  });
});

describe("toTalentPublicView — externalCredits", () => {
  function credit(
    id: string,
    createdAt: string,
    overrides: Record<string, unknown> = {},
  ) {
    return {
      id,
      talentId: "t1",
      title: `Credit ${id}`,
      url: null,
      year: null,
      client: null,
      note: null,
      createdAt: new Date(createdAt),
      ...overrides,
    };
  }

  it("tolerates an unloaded relation as []", () => {
    const view = toTalentPublicView(talent([]));
    expect(view.externalCredits).toEqual([]);
  });

  it("maps loaded credits newest-first with explicit fields only", () => {
    const t = {
      ...talent([]),
      externalCredits: [
        credit("old", "2026-07-01T00:00:00Z"),
        credit("new", "2026-08-01T00:00:00Z", {
          url: "https://vimeo.com/x",
          year: 2025,
          client: "Studio Misr",
          note: "Lead role",
        }),
      ],
    } as unknown as TalentWithMedia;
    const view = toTalentPublicView(t);
    expect(view.externalCredits.map((c) => c.id)).toEqual(["new", "old"]);
    expect(view.externalCredits[0]).toEqual({
      id: "new",
      title: "Credit new",
      url: "https://vimeo.com/x",
      year: 2025,
      client: "Studio Misr",
      note: "Lead role",
      projectTypeKey: null,
      billing: null,
    });
    // Prisma-only columns must not leak into the view.
    expect(view.externalCredits[0]).not.toHaveProperty("talentId");
    expect(view.externalCredits[0]).not.toHaveProperty("createdAt");
  });
});

describe("toTalentSearchRow", () => {
  it("returns the compact projection with privacy invariants applied", () => {
    const row = toTalentSearchRow(talent([image()]));
    // Strictly smaller than TalentPublicView — no bio / skills / dialects /
    // completeness exposed in the search row.
    expect(row).not.toHaveProperty("bio");
    expect(row).not.toHaveProperty("skills");
    expect(row).not.toHaveProperty("dialects");
    expect(row).not.toHaveProperty("voiceSamples");
    expect(row).not.toHaveProperty("completeness");
    expect(row).toMatchObject({
      id: "t1",
      displayName: "Mario T",
      categories: ["ACTOR"],
      governorate: "Cairo",
      city: "Cairo",
      primaryPhotoUrl: "https://media/headshot.jpg",
      verified: false,
    });
    // lastActiveBucket comes from a date-relative helper; assert the shape
    // rather than the specific bucket so the test doesn't break with
    // each passing day.
    expect(["today", "this_week", "this_month", "older"]).toContain(
      row.lastActiveBucket,
    );
    expect(row.ageBucket).not.toBeNull();
  });

  it("masks city to null when locationPrecision = GOVERNORATE", () => {
    const t = talent([]);
    const masked = { ...t, locationPrecision: "GOVERNORATE" as const };
    const row = toTalentSearchRow(masked as TalentWithMedia);
    expect(row.city).toBeNull();
    expect(row.governorate).toBe("Cairo");
  });

  it("nulls ageBucket when hideAge is true", () => {
    const t = talent([]);
    const hidden = { ...t, hideAge: true };
    const row = toTalentSearchRow(hidden as TalentWithMedia);
    expect(row.ageBucket).toBeNull();
  });

  it("nulls ageBucket when isMinor (consent-approved or not)", () => {
    const t = talent([]);
    const minor = { ...t, isMinor: true };
    const row = toTalentSearchRow(minor as TalentWithMedia);
    expect(row.ageBucket).toBeNull();
  });

  it("falls back to null primaryPhotoUrl when there is no primary IMAGE", () => {
    const row = toTalentSearchRow(talent([audio("EGYPTIAN")]));
    expect(row.primaryPhotoUrl).toBeNull();
  });

  it("respects the verified opt override", () => {
    const row = toTalentSearchRow(talent([image()]), { verified: true });
    expect(row.verified).toBe(true);
  });

  describe("reel (round 4 set 3)", () => {
    function video(overrides: Partial<MediaAsset> = {}): MediaAsset {
      return image({
        id: "v1",
        kind: "VIDEO",
        url: "https://media/reel.mp4",
        mimeType: "video/mp4",
        isPrimary: false,
        isShowreel: true,
        durationMs: 61_400,
        ...overrides,
      });
    }

    it("is null when the talent has no showreel", () => {
      expect(toTalentSearchRow(talent([image()])).reel).toBeNull();
      // A plain gallery video is not a reel.
      const plain = video({ isShowreel: false });
      expect(toTalentSearchRow(talent([image(), plain])).reel).toBeNull();
    });

    it("rounds the showreel length to whole seconds", () => {
      expect(toTalentSearchRow(talent([image(), video()])).reel).toEqual({
        durationSec: 61,
      });
      const half = video({ durationMs: 1_500 });
      expect(toTalentSearchRow(talent([half])).reel).toEqual({
        durationSec: 2,
      });
    });

    it("keeps the reel with a null length when none was reported", () => {
      const unknown = video({ durationMs: null });
      expect(toTalentSearchRow(talent([unknown])).reel).toEqual({
        durationSec: null,
      });
    });

    it("ignores a deleted showreel", () => {
      const gone = video({ deletedAt: new Date("2026-12-01T00:00:00Z") });
      expect(toTalentSearchRow(talent([image(), gone])).reel).toBeNull();
    });

    it("parses against the shared schema", () => {
      // The shared fixture predates the rating columns; add them so the
      // whole row is valid.
      const rated = {
        ...talent([image(), video()]),
        ratingAvg: 4.5,
        ratingCount: 2,
      } as TalentWithMedia;
      const row = toTalentSearchRow(rated);
      expect(TalentSearchRow.parse(row).reel).toEqual({ durationSec: 61 });
      // Rows from a server before set 3 carry no reel and still parse.
      const { reel: _reel, ...older } = row;
      expect(TalentSearchRow.parse(older).reel).toBeUndefined();
    });
  });
});

// QA 2026-11-02 (N-6): every non-owner view is built from an allow-list, so a
// new column never reaches producers or the public by default.
describe("toTalentPublicView — non-owner allow-list", () => {
  const NON_OWNER_KEYS = [
    "id",
    "displayName",
    "stageName",
    "slug",
    "bio",
    "categories",
    "skills",
    "skillsDetailed",
    "languages",
    "dialects",
    "heightCm",
    "gender",
    "governorate",
    "city",
    "age",
    "ageBucket",
    "primaryPhotoUrl",
    "verified",
    "idVerifiedAt",
    "foundingTalent",
    "verifiedCount",
    "completeness",
    "lastActiveBucket",
    "openToTravel",
    "ratingAvg",
    "ratingCount",
    "recommendPct",
    "media",
    "socialLinks",
    "externalCredits",
    "missingItems",
    "weightKg",
    "skinTone",
    "clothingSize",
    "shoeSizeEu",
    "hairColor",
    "hairTexture",
    "hairLength",
    "eyeColor",
    "hasTattoo",
    "tattooLocation",
    "eyewear",
    "hasBraces",
    "isUnionMember",
    "hasPassport",
    "travelReadiness",
    "fears",
    "lookChanges",
    "scars",
    // Talent profile phase (B1).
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
    // UX phase B3a.
    "availableFrom",
    "travelGovernorates",
    "build",
    "genderIdentity",
    // UX phase B3b.
    "inseamCm",
    "shouldersCm",
    "topSize",
    "voiceSample",
    // Design profile fields (nationality is null for PUBLIC).
    "nationality",
    "facialHair",
    "remoteWork",
    "workSchedule",
    "actingExperience",
    "commercialExperience",
    "modelingExperience",
    "specializations",
    "actingGenres",
    "rolePreferences",
    "modelingPreferences",
    "onCameraSpeaking",
    "preferredIndustries",
    "contentTypes",
  ].sort();

  function full(): TalentWithMedia {
    return {
      ...talent([image()]),
      weightKg: 70,
      bloodType: "A_POS",
      allergies: "nuts",
      fears: ["heights"],
      hiddenAt: new Date("2026-11-01T00:00:00Z"),
      hiddenReason: "review",
      blockedProducers: ["p1"],
    } as unknown as TalentWithMedia;
  }

  it.each([
    // B4: tabReady is CASTING only (a ranking signal, not for PUBLIC).
    ["CASTING", [...NON_OWNER_KEYS, "tabReady"].sort()],
    ["PUBLIC", NON_OWNER_KEYS],
  ] as const)("gives %s exactly the allow-listed keys", (audience, keys) => {
    const view = toTalentPublicView(full(), {
      audience,
      revealContact: true,
      revealWeight: true,
    });
    expect(Object.keys(view).sort()).toEqual(keys);
  });

  it.each(["CASTING", "PUBLIC"] as const)(
    "keeps owner-only fields away from %s",
    (audience) => {
      const view = toTalentPublicView(full(), {
        audience,
        revealContact: true,
        revealWeight: true,
      });
      expect(view.missingItems).toEqual([]);
      expect(view).not.toHaveProperty("hiddenAt");
      expect(view).not.toHaveProperty("hiddenReason");
      expect(view).not.toHaveProperty("blockedProducerIds");
      expect(view).not.toHaveProperty("pendingPrompts");
      expect(view).not.toHaveProperty("bloodType");
      expect(view).not.toHaveProperty("allergies");
      expect(view.fears).toEqual([]);
    },
  );

  it("gives weight to a casting viewer only when revealed (verified producer)", () => {
    expect(toTalentPublicView(full(), { audience: "CASTING" }).weightKg).toBe(
      null,
    );
    expect(
      toTalentPublicView(full(), { audience: "CASTING", revealWeight: true })
        .weightKg,
    ).toBe(70);
    expect(
      toTalentPublicView(full(), { audience: "PUBLIC", revealWeight: true })
        .weightKg,
    ).toBeNull();
  });

  it("gives inseam and shoulders like chest / waist / hips, and top size like clothing size (UX phase B3b)", () => {
    const measured = {
      ...full(),
      chestCm: 90,
      inseamCm: 80,
      shouldersCm: 45,
      clothingSize: "L",
      topSize: "M",
    } as unknown as TalentWithMedia;
    const read = (opts: Parameters<typeof toTalentPublicView>[1]) => {
      const v = toTalentPublicView(measured, opts);
      return {
        body: [v.chestCm, v.inseamCm, v.shouldersCm],
        sizes: [v.clothingSize, v.topSize],
      };
    };
    const shown = { body: [90, 80, 45], sizes: ["L", "M"] };
    const hidden = { body: [null, null, null], sizes: ["L", "M"] };
    expect(read({ audience: "OWNER" })).toEqual(shown);
    expect(read({ audience: "CASTING", revealWeight: true })).toEqual(shown);
    expect(read({ audience: "CASTING" })).toEqual(hidden);
    expect(read({ audience: "PUBLIC", revealWeight: true })).toEqual(hidden);
    expect(read({ audience: "PUBLIC" })).toEqual(hidden);
  });

  it("still gives the owner the owner-only fields", () => {
    const view = toTalentPublicView(full(), { audience: "OWNER" });
    expect(view.missingItems.length).toBeGreaterThan(0);
    expect(view.hiddenReason).toBe("review");
    expect(view.weightKg).toBe(70);
    expect(view.allergies).toBe("nuts");
  });
});

// Profile phase B2: producers (and everyone else but the owner) stop
// receiving these four keys at all — absent, not null.
describe("toTalentPublicView — producer privacy (B2)", () => {
  const WITHHELD = [
    "bloodType",
    "maritalStatus",
    "educationLevel",
    "allergies",
  ] as const;

  function filled(): TalentWithMedia {
    return {
      ...talent([image()]),
      // Columns the bare fixture leaves out, so the view parses.
      ratingCount: 0,
      fears: [],
      lookChanges: [],
      bloodType: "AB_NEG",
      maritalStatus: "MARRIED",
      educationLevel: "POSTGRADUATE",
      allergies: "peanuts and shellfish",
    } as unknown as TalentWithMedia;
  }

  const NON_OWNER_OPTS = [
    ["CASTING", {}],
    ["CASTING + revealWeight", { revealWeight: true }],
    ["CASTING + revealContact", { revealContact: true }],
    [
      "CASTING + revealWeight + revealContact",
      { revealWeight: true, revealContact: true },
    ],
    ["PUBLIC", { audience: "PUBLIC" as const }],
    [
      "PUBLIC + reveal flags",
      { audience: "PUBLIC" as const, revealWeight: true, revealContact: true },
    ],
  ] as const;

  it.each(NON_OWNER_OPTS)("leaves the four keys out for %s", (_label, opts) => {
    const view = toTalentPublicView(filled(), {
      audience: "CASTING",
      ...opts,
    });
    for (const key of WITHHELD) {
      expect(key in view).toBe(false);
      expect(view).not.toHaveProperty(key);
    }
    // Absent, so a JSON body never names them either.
    const json = JSON.stringify(view);
    for (const key of WITHHELD) expect(json).not.toContain(`"${key}"`);
    expect(json).not.toContain("peanuts");
  });

  it("leaves them out when the stored values are null too", () => {
    const view = toTalentPublicView(talent([image()]), { audience: "PUBLIC" });
    for (const key of WITHHELD) expect(key in view).toBe(false);
  });

  it("leaves them out on the default audience (CASTING)", () => {
    const view = toTalentPublicView(filled());
    for (const key of WITHHELD) expect(key in view).toBe(false);
  });

  it("keeps the other owner-only keys as they were (emitted empty)", () => {
    const view = toTalentPublicView(
      {
        ...filled(),
        scars: "left forearm",
        hasTattoo: true,
        tattooLocation: "inner wrist",
        fears: ["heights"],
        weightKg: 70,
      } as unknown as TalentWithMedia,
      { audience: "CASTING" },
    );
    expect(view).toHaveProperty("scars", null);
    expect(view).toHaveProperty("tattooLocation", null);
    expect(view).toHaveProperty("fears", []);
    expect(view).toHaveProperty("missingItems", []);
    expect(view).toHaveProperty("weightKg", null);
    expect(view).toHaveProperty("socialLinks", []);
  });

  it.each([
    ["audience: OWNER", { audience: "OWNER" as const }],
    ["viewerIsOwner", { viewerIsOwner: true }],
  ])("gives the owner all four, filled (%s)", (_label, opts) => {
    const view = toTalentPublicView(filled(), opts);
    expect(view).toHaveProperty("bloodType", "AB_NEG");
    expect(view).toHaveProperty("maritalStatus", "MARRIED");
    expect(view).toHaveProperty("educationLevel", "POSTGRADUATE");
    expect(view).toHaveProperty("allergies", "peanuts and shellfish");
  });

  it("gives the owner all four as null when unset", () => {
    const view = toTalentPublicView(talent([image()]), { audience: "OWNER" });
    for (const key of WITHHELD) expect(view).toHaveProperty(key, null);
  });

  it("still parses against the shared schema on every audience", () => {
    for (const audience of ["OWNER", "CASTING", "PUBLIC"] as const) {
      const parsed = TalentPublicView.safeParse(
        toTalentPublicView(filled(), { audience, revealWeight: true }),
      );
      expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
    }
  });
});

describe("toBlockedProducerView (N-07)", () => {
  it("maps only the recognisable fields, never contact data", () => {
    const row = {
      id: "p1",
      companyName: "Nile Studios",
      companyType: "studio",
      logoUrl: null,
      verified: true,
      // Extra columns a careless select could let through.
      website: "https://nile.example",
      city: "Giza",
    };
    expect(toBlockedProducerView(row)).toEqual({
      producerId: "p1",
      companyName: "Nile Studios",
      companyType: "studio",
      logoUrl: null,
      verified: true,
    });
  });
});

describe("toTalentPublicView — foundingTalent (talent referral program)", () => {
  it("is false until foundingTalentAt is set", () => {
    const view = toTalentPublicView(talent([image()]));
    expect(view.foundingTalent).toBe(false);
  });

  it.each(["OWNER", "CASTING", "PUBLIC"] as const)(
    "is true for %s once foundingTalentAt is set",
    (audience) => {
      const founded = {
        ...talent([image()]),
        foundingTalentAt: new Date("2026-12-16T10:00:00Z"),
      } as unknown as TalentWithMedia;
      const view = toTalentPublicView(founded, { audience });
      expect(view.foundingTalent).toBe(true);
    },
  );
});

// Design profile fields (docs/ux-phase/B9-design-profile-fields.md).
describe("toTalentPublicView — design profile fields", () => {
  function designed(): TalentWithMedia {
    return {
      ...talent([image()]),
      nationality: "EG",
      facialHair: "SHORT_BEARD",
      remoteWork: true,
      workSchedule: "FLEXIBLE",
      actingExperience: "INTERMEDIATE",
      commercialExperience: "BEGINNER",
      modelingExperience: null,
      specializations: ["FILM_TV", "COMMERCIAL_ACTING"],
      actingGenres: ["DRAMA", "COMEDY", "THRILLER"],
      rolePreferences: ["LEAD", "SUPPORTING", "SPEAKING"],
      modelingPreferences: ["ECOMMERCE"],
      onCameraSpeaking: true,
      preferredIndustries: ["FOOD_DRINKS", "RETAIL", "HOSPITALITY"],
      contentTypes: ["UGC"],
    } as unknown as TalentWithMedia;
  }

  const SHARED = {
    facialHair: "SHORT_BEARD",
    remoteWork: true,
    workSchedule: "FLEXIBLE",
    actingExperience: "INTERMEDIATE",
    commercialExperience: "BEGINNER",
    modelingExperience: null,
    specializations: ["FILM_TV", "COMMERCIAL_ACTING"],
    actingGenres: ["DRAMA", "COMEDY", "THRILLER"],
    rolePreferences: ["LEAD", "SUPPORTING", "SPEAKING"],
    modelingPreferences: ["ECOMMERCE"],
    onCameraSpeaking: true,
    preferredIndustries: ["FOOD_DRINKS", "RETAIL", "HOSPITALITY"],
    contentTypes: ["UGC"],
  };

  it("gives the owner every field", () => {
    const view = toTalentPublicView(designed(), { viewerIsOwner: true });
    expect(view).toMatchObject({ ...SHARED, nationality: "EG" });
  });

  it("gives casting viewers every field, verified or not", () => {
    for (const revealWeight of [true, false]) {
      const view = toTalentPublicView(designed(), {
        audience: "CASTING",
        revealWeight,
      });
      expect(view).toMatchObject({ ...SHARED, nationality: "EG" });
    }
  });

  it("gives the public everything but the nationality", () => {
    const view = toTalentPublicView(designed(), { audience: "PUBLIC" });
    expect(view).toMatchObject(SHARED);
    expect(view.nationality).toBeNull();
  });

  it("reads a row from before the migration as not said", () => {
    const view = toTalentPublicView(talent([image()]), { viewerIsOwner: true });
    expect(view).toMatchObject({
      nationality: null,
      facialHair: null,
      remoteWork: null,
      workSchedule: null,
      actingExperience: null,
      specializations: [],
      actingGenres: [],
      rolePreferences: [],
      modelingPreferences: [],
      onCameraSpeaking: null,
      preferredIndustries: [],
      contentTypes: [],
    });
  });
});
