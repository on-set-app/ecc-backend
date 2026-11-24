import type {
  CompletenessMediaInput,
  CompletenessProfileInput,
} from "./completeness";
import { computeCompleteness } from "./completeness";

// =============================================================================
// Completeness v2 spec — §2.4 weight table (sum 100), missingItems ordering
// (weight desc, then table order), the ≥8-of-18 attributes threshold, and
// soft-delete filtering.
// =============================================================================

function media(
  overrides: Partial<CompletenessMediaInput> = {},
): CompletenessMediaInput {
  return {
    kind: "IMAGE",
    shotType: null,
    isPrimary: false,
    isShowreel: false,
    deletedAt: null,
    ...overrides,
  };
}

/** Exactly 8 of the 18 G2 attribute fields — the threshold boundary. */
const EIGHT_ATTRIBUTES: Partial<CompletenessProfileInput> = {
  skinTone: "WHEAT",
  clothingSize: "M",
  shoeSizeEu: 42,
  hairColor: "BLACK",
  hairTexture: "WAVY",
  hairLength: "SHORT",
  eyeColor: "BROWN",
  hasTattoo: false, // false is a real answer — must count as filled
};

function fullProfile(): CompletenessProfileInput {
  return {
    displayName: "Layla Hassan",
    bio: "Cairo-based actor.",
    categories: ["ACTOR"],
    skills: ["improv", "singing", "horseback"],
    languages: ["ar", "en"],
    heightCm: 168,
    socialLinks: [
      { platform: "INSTAGRAM", url: "https://instagram.com/layla" },
    ],
    ...EIGHT_ATTRIBUTES,
  };
}

function fullMedia(): CompletenessMediaInput[] {
  return [
    media({ shotType: "HEADSHOT", isPrimary: true }),
    media({ shotType: "FULL_BODY" }),
    media({ shotType: "PROFILE" }),
    media({ shotType: "THREE_QUARTER" }),
    media({ shotType: "DIGITALS" }),
    media({ kind: "VIDEO", isShowreel: true }),
  ];
}

describe("computeCompleteness v2", () => {
  it("returns 100 with no missing items for a fully populated profile", () => {
    const result = computeCompleteness(fullProfile(), fullMedia());
    expect(result.score).toBe(100);
    expect(result.missingItems).toEqual([]);
  });

  it("returns 0 and every key ordered weight desc then table order for an empty profile", () => {
    const result = computeCompleteness({}, []);
    expect(result.score).toBe(0);
    expect(result.missingItems).toEqual([
      // weight 10, table order
      "bio",
      "skills",
      "headshot",
      "showreel",
      "attributes",
      // weight 5, table order
      "display_name",
      "categories",
      "languages",
      "height",
      "full_body",
      "profile_shot",
      "three_quarter",
      "digitals",
      "primary_photo",
      "social_links",
    ]);
  });

  it("deducts exactly the item weight (headshot = 10)", () => {
    const noHeadshot = fullMedia().filter((m) => m.shotType !== "HEADSHOT");
    // Keep primary_photo filled via another primary image.
    noHeadshot.push(media({ shotType: "OTHER", isPrimary: true }));
    const result = computeCompleteness(fullProfile(), noHeadshot);
    expect(result.score).toBe(90);
    expect(result.missingItems).toEqual(["headshot"]);
  });

  it("weighs the showreel 10, the share the retired voice sample left", () => {
    const noReel = fullMedia().filter((m) => m.kind !== "VIDEO");
    const result = computeCompleteness(fullProfile(), noReel);
    expect(result.score).toBe(90);
    expect(result.missingItems).toEqual(["showreel"]);
  });

  it("gives a leftover AUDIO row (retired voice sample) no credit", () => {
    const result = computeCompleteness(
      {},
      [media({ kind: "AUDIO" })],
    );
    expect(result.score).toBe(0);
    expect(result.missingItems).not.toContain("voice_sample");
  });

  it("counts attributes filled at exactly 8 of 18 fields, missing at 7", () => {
    const sevenAttributes = { ...fullProfile(), hasTattoo: null };
    const seven = computeCompleteness(sevenAttributes, fullMedia());
    expect(seven.missingItems).toEqual(["attributes"]);
    expect(seven.score).toBe(90);

    const eight = computeCompleteness(fullProfile(), fullMedia());
    expect(eight.missingItems).not.toContain("attributes");
  });

  it("requires ≥3 skills and non-empty bio", () => {
    const result = computeCompleteness(
      { ...fullProfile(), skills: ["a", "b"], bio: "   " },
      fullMedia(),
    );
    expect(result.score).toBe(80);
    expect(result.missingItems).toEqual(["bio", "skills"]);
  });

  it("ignores soft-deleted media", () => {
    const deletedAt = new Date("2026-08-01T00:00:00Z");
    const result = computeCompleteness(
      fullProfile(),
      fullMedia().map((m) => ({ ...m, deletedAt })),
    );
    expect(result.missingItems).toEqual([
      "headshot",
      "showreel",
      "full_body",
      "profile_shot",
      "three_quarter",
      "digitals",
      "primary_photo",
    ]);
    expect(result.score).toBe(55);
  });

  it("only IMAGE assets satisfy typed slots and only VIDEO satisfies showreel", () => {
    const wrongKinds = [
      media({ kind: "VIDEO", shotType: "HEADSHOT" }),
      media({ kind: "IMAGE", isShowreel: true }),
    ];
    const result = computeCompleteness({}, wrongKinds);
    expect(result.missingItems).toContain("headshot");
    expect(result.missingItems).toContain("showreel");
  });

  it('degrades a malformed socialLinks jsonb value to "missing"', () => {
    const result = computeCompleteness(
      { ...fullProfile(), socialLinks: "not-an-array" },
      fullMedia(),
    );
    expect(result.missingItems).toEqual(["social_links"]);
  });
});
