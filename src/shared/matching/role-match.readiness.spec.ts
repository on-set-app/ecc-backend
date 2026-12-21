import { MATCH_TIER_STRONG } from "../constants/discovery";

import {
  GENDER_MISMATCH_MAX_PCT,
  matchTier,
  NOT_READY_MAX_PCT,
  scoreRoleForTalent,
  type RoleMatchInput,
  type TalentMatchInput,
} from "./role-match";

// =============================================================================
// Talent profile phase (B4) — the readiness cap on role-fit scores. A talent
// who holds the role's tab(s) but is ready for none of them scores at most
// one point under Strong, like the gender-mismatch cap. Kept apart from
// role-match.spec.ts so it stays clear of the playing-age work there.
// =============================================================================

function makeRole(overrides: Partial<RoleMatchInput> = {}): RoleMatchInput {
  return {
    categories: ["ACTOR"],
    requiredSkills: [],
    gender: null,
    ageMin: null,
    ageMax: null,
    dialects: [],
    governorate: "Cairo",
    heightMinCm: null,
    heightMaxCm: null,
    weightMinKg: null,
    weightMaxKg: null,
    ...overrides,
  };
}

function makeTalent(
  overrides: Partial<TalentMatchInput> = {},
): TalentMatchInput {
  return {
    categories: ["ACTOR"],
    skills: [],
    gender: "MALE",
    dialects: ["EGYPTIAN"],
    governorate: "Cairo",
    age: 30,
    heightCm: 178,
    weightKg: 75,
    readyTabs: ["ACTING", "COMMERCIAL", "MODELING"],
    ...overrides,
  };
}

describe("scoreRoleForTalent — readiness cap (B4)", () => {
  it("sits one point under Strong", () => {
    expect(NOT_READY_MAX_PCT).toBe(MATCH_TIER_STRONG - 1);
  });

  it("caps a perfect fit who is not ready for the role's tab", () => {
    const role = makeRole();
    expect(scoreRoleForTalent(role, makeTalent())).toBe(100);
    const capped = scoreRoleForTalent(role, makeTalent({ readyTabs: [] }));
    expect(capped).toBe(NOT_READY_MAX_PCT);
    expect(matchTier(capped)).toBe("GOOD");
  });

  it("caps when the talent is ready only for a tab the role does not reach", () => {
    const talent = makeTalent({
      categories: ["ACTOR", "FASHION_MODEL"],
      readyTabs: ["MODELING"],
    });
    expect(scoreRoleForTalent(makeRole(), talent)).toBe(NOT_READY_MAX_PCT);
  });

  it("does not cap when the talent is ready for one of the role's tabs", () => {
    const role = makeRole({ categories: ["ACTOR", "FASHION_MODEL"] });
    const talent = makeTalent({
      categories: ["ACTOR", "FASHION_MODEL"],
      readyTabs: ["MODELING"],
    });
    expect(scoreRoleForTalent(role, talent)).toBe(100);
  });

  it("never caps a role whose categories open no tab", () => {
    const role = makeRole({ categories: ["CONTENT_CREATOR"] });
    const talent = makeTalent({
      categories: ["CONTENT_CREATOR", "ACTOR"],
      readyTabs: [],
    });
    expect(scoreRoleForTalent(role, talent)).toBe(100);
  });

  it("does not cap when the talent lacks the role's tab", () => {
    // The category facet already scores the mismatch; readiness adds nothing.
    const role = makeRole({ categories: ["COMMERCIAL_TALENT"] });
    const ready = makeTalent({ categories: ["ACTOR"] });
    const notReady = makeTalent({ categories: ["ACTOR"], readyTabs: [] });
    expect(scoreRoleForTalent(role, notReady)).toBe(
      scoreRoleForTalent(role, ready),
    );
  });

  it("reaches a modeling kind through a MODEL role, and caps a MODEL-only talent", () => {
    const role = makeRole({ categories: ["MODEL"] });
    expect(
      scoreRoleForTalent(
        role,
        makeTalent({ categories: ["BEAUTY_MODEL"], readyTabs: ["MODELING"] }),
      ),
    ).toBe(100);
    // MODEL alone never makes the Modeling tab ready, so it stays capped.
    expect(
      scoreRoleForTalent(
        role,
        makeTalent({ categories: ["MODEL"], readyTabs: [] }),
      ),
    ).toBe(NOT_READY_MAX_PCT);
  });

  it("leaves a score already under the cap alone", () => {
    const role = makeRole({
      heightMinCm: 190,
      heightMaxCm: 200,
      dialects: ["SAIDI"],
      governorate: "Alexandria",
    });
    const ready = scoreRoleForTalent(role, makeTalent());
    expect(ready).toBeLessThan(NOT_READY_MAX_PCT);
    expect(scoreRoleForTalent(role, makeTalent({ readyTabs: [] }))).toBe(ready);
  });

  it("never caps when readiness is unknown", () => {
    expect(
      scoreRoleForTalent(makeRole(), makeTalent({ readyTabs: undefined })),
    ).toBe(100);
  });

  it("works together with the gender cap: one cap, never stacked", () => {
    const role = makeRole({ gender: "FEMALE" });
    const mismatchedReady = scoreRoleForTalent(role, makeTalent());
    const mismatchedNotReady = scoreRoleForTalent(
      role,
      makeTalent({ readyTabs: [] }),
    );
    expect(mismatchedReady).toBeLessThanOrEqual(GENDER_MISMATCH_MAX_PCT);
    expect(mismatchedNotReady).toBe(mismatchedReady);
    // Matching gender, not ready: the readiness cap alone.
    const matched = makeRole({ gender: "MALE" });
    expect(scoreRoleForTalent(matched, makeTalent({ readyTabs: [] }))).toBe(
      NOT_READY_MAX_PCT,
    );
    expect(scoreRoleForTalent(matched, makeTalent())).toBe(100);
  });
});
