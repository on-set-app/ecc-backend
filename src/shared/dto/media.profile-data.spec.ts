import { ShotTypeValues } from "../enums";

import {
  isTypedShotType,
  MediaAssetView,
  RegisterMediaInput,
  SHOT_TYPE_LIMITS,
  shotTypeLimit,
  TYPED_SHOT_TYPES,
  UpdateMediaInput,
} from "./media";

// Talent profile phase (B1): the intro video, counted slots and the relabel
// body.

const VIDEO = { key: "talent/t1/video/01.mp4", kind: "VIDEO" } as const;
const IMAGE = { key: "talent/t1/image/01.jpg", kind: "IMAGE" } as const;

describe("RegisterMediaInput.isIntro", () => {
  it("accepts isIntro on a VIDEO", () => {
    const r = RegisterMediaInput.safeParse({ ...VIDEO, isIntro: true });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.isIntro).toBe(true);
  });

  it("refuses isIntro: true on an IMAGE", () => {
    const r = RegisterMediaInput.safeParse({ ...IMAGE, isIntro: true });
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.issues.map((i) => i.path.join("."))).toEqual(["isIntro"]);
    }
  });

  it("leaves isIntro absent when not sent, and tolerates false anywhere", () => {
    const r = RegisterMediaInput.safeParse(VIDEO);
    expect(r.success && !("isIntro" in r.data)).toBe(true);
    expect(
      RegisterMediaInput.safeParse({ ...IMAGE, isIntro: false }).success,
    ).toBe(true);
  });

  it("accepts the NATURAL shot type on an IMAGE", () => {
    expect(
      RegisterMediaInput.safeParse({ ...IMAGE, shotType: "NATURAL" }).success,
    ).toBe(true);
  });
});

describe("slots", () => {
  it("keeps HEADSHOT, FULL_BODY, PROFILE and THREE_QUARTER one per slot", () => {
    expect(TYPED_SHOT_TYPES).toEqual([
      "HEADSHOT",
      "FULL_BODY",
      "PROFILE",
      "THREE_QUARTER",
    ]);
    expect(isTypedShotType("DIGITALS")).toBe(false);
    expect(isTypedShotType("NATURAL")).toBe(false);
  });

  it("counts DIGITALS up to 4 and NATURAL up to 6", () => {
    expect(SHOT_TYPE_LIMITS).toEqual({ DIGITALS: 4, NATURAL: 6 });
  });

  it("gives every shot type its limit", () => {
    const limits = Object.fromEntries(
      ShotTypeValues.map((t) => [t, shotTypeLimit(t)]),
    );
    expect(limits).toEqual({
      HEADSHOT: 1,
      FULL_BODY: 1,
      PROFILE: 1,
      THREE_QUARTER: 1,
      DIGITALS: 4,
      OTHER: null,
      NATURAL: 6,
    });
    expect(shotTypeLimit(null)).toBeNull();
    expect(shotTypeLimit(undefined)).toBeNull();
  });
});

describe("UpdateMediaInput", () => {
  it("accepts a shot type, a capture date, nulls and an empty body", () => {
    for (const body of [
      { shotType: "DIGITALS" },
      { shotType: null },
      { capturedAt: "2026-05-01T00:00:00.000Z" },
      { capturedAt: null },
      { shotType: "NATURAL", capturedAt: "2026-05-01T00:00:00.000Z" },
      {},
    ]) {
      expect(UpdateMediaInput.safeParse(body).success).toBe(true);
    }
  });

  it("refuses an unknown shot type and a non-ISO date", () => {
    expect(UpdateMediaInput.safeParse({ shotType: "SELFIE" }).success).toBe(
      false,
    );
    expect(UpdateMediaInput.safeParse({ capturedAt: "2026-05" }).success).toBe(
      false,
    );
  });
});

describe("MediaAssetView.isIntro", () => {
  it("is optional, so a view from an older server still parses", () => {
    expect(MediaAssetView.shape.isIntro.isOptional()).toBe(true);
  });
});
