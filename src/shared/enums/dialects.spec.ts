import {
  ARABIC_DIALECTS,
  DIALECT_GROUPS,
  DIALECT_OTHER,
  DIALECT_PICKER_ORDER,
  DialectValues,
  EGYPTIAN_DIALECTS,
} from "./index";

// =============================================================================
// Production round 2 (decision 12) — the dialect list grew from five to
// fourteen, and every picker shows it as two groups (Egyptian / Arabic) with
// OTHER last. The groups are the pickers' only source, so a value missing
// from them would be a dialect nobody can ever pick.
// =============================================================================

describe("Dialect groups", () => {
  it("keeps the round-1 values and adds the round-2 ones", () => {
    expect([...DialectValues].sort()).toEqual(
      [
        "ALEXANDRIAN",
        "BEDOUIN",
        "CANAL",
        "EGYPTIAN",
        "FELLAHI",
        "IRAQI",
        "KHALEEJI",
        "LEVANTINE",
        "MAGHREBI",
        "MSA",
        "NUBIAN",
        "OTHER",
        "SAIDI",
        "SUDANESE",
      ].sort(),
    );
  });

  it("groups Egyptian dialects first, Cairene leading", () => {
    expect(EGYPTIAN_DIALECTS).toEqual([
      "EGYPTIAN",
      "SAIDI",
      "ALEXANDRIAN",
      "CANAL",
      "FELLAHI",
      "BEDOUIN",
      "NUBIAN",
    ]);
  });

  it("groups the other Arabic dialects second, MSA last among them", () => {
    expect(ARABIC_DIALECTS).toEqual([
      "KHALEEJI",
      "LEVANTINE",
      "IRAQI",
      "MAGHREBI",
      "SUDANESE",
      "MSA",
    ]);
  });

  it("orders the picker as Egyptian, Arabic, then OTHER", () => {
    expect(DIALECT_PICKER_ORDER).toEqual([
      ...EGYPTIAN_DIALECTS,
      ...ARABIC_DIALECTS,
      DIALECT_OTHER,
    ]);
    expect(DIALECT_GROUPS.map((g) => g.id)).toEqual(["EGYPTIAN", "ARABIC"]);
  });

  it("offers every dialect exactly once", () => {
    expect(new Set(DIALECT_PICKER_ORDER).size).toBe(
      DIALECT_PICKER_ORDER.length,
    );
    expect([...DIALECT_PICKER_ORDER].sort()).toEqual([...DialectValues].sort());
  });
});
