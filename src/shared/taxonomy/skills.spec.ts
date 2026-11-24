import { DialectValues } from "../enums";

import { LEGACY_DIALECT_SKILL_VALUES } from "./skills";

// =============================================================================
// Production round 2 (decision 12) — the dialect "skills" the talk group used
// to list are dialects now. Migration 20261124121100 moves stored picks with
// exactly this map; the integration spec dialect-skill-migration.spec.ts runs
// the real SQL against seeded rows and checks it agrees with this table.
// =============================================================================

describe("LEGACY_DIALECT_SKILL_VALUES", () => {
  it("maps each legacy dialect skill to its dialect", () => {
    expect(LEGACY_DIALECT_SKILL_VALUES).toEqual({
      صعيدي: "SAIDI",
      إسكندراني: "ALEXANDRIAN",
      بورسعيدي: "CANAL",
      نوبي: "NUBIAN",
      بدوي: "BEDOUIN",
      خليجي: "KHALEEJI",
      شامي: "LEVANTINE",
      مغربي: "MAGHREBI",
      "عربي فصحى سليم": "MSA",
    });
  });

  it("only targets dialects the enum knows", () => {
    for (const dialect of Object.values(LEGACY_DIALECT_SKILL_VALUES)) {
      expect(DialectValues).toContain(dialect);
    }
  });
});
