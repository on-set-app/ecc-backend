import { slugBaseFromDisplayName } from "./slug";

// =============================================================================
// Share-slug base spec — must stay byte-identical with the SQL backfill in
// migration 20260805190000_onset_p4_compcard (lowercase, whitespace → '-',
// keep [a-z0-9 / Arabic U+0600–U+06FF / '-'], collapse + trim hyphens,
// 'talent' fallback under 2 chars).
// =============================================================================

describe("slugBaseFromDisplayName", () => {
  it("lowercases Latin names and joins whitespace runs with single hyphens", () => {
    expect(slugBaseFromDisplayName("Layla  Hassan")).toBe("layla-hassan");
  });

  it("keeps Arabic letters (Arabic slugs are valid URLs)", () => {
    expect(slugBaseFromDisplayName("ليلى حسن")).toBe("ليلى-حسن");
  });

  it("strips characters outside the allowed set and collapses hyphen runs", () => {
    expect(slugBaseFromDisplayName("Sara! O'Neil (Star)")).toBe(
      "sara-oneil-star",
    );
    expect(slugBaseFromDisplayName("a -- b")).toBe("a-b");
  });

  it("trims leading and trailing hyphens", () => {
    expect(slugBaseFromDisplayName(" - Omar - ")).toBe("omar");
  });

  it("falls back to 'talent' when fewer than 2 chars survive", () => {
    expect(slugBaseFromDisplayName("@#$%")).toBe("talent");
    expect(slugBaseFromDisplayName("X")).toBe("talent");
    expect(slugBaseFromDisplayName("!!a!!")).toBe("talent");
  });

  it("keeps digits", () => {
    expect(slugBaseFromDisplayName("Agent 007")).toBe("agent-007");
  });
});
