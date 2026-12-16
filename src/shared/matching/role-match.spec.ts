import type { TalentCategory } from "../enums";

import {
  ageFromDob,
  matchTier,
  RoleMatchWeights,
  scoreRoleForTalent,
  type RoleMatchInput,
  type TalentMatchInput,
} from "./role-match";

// =============================================================================
// Role-fit scoring (ON-SET Phase 7).
// -----------------------------------------------------------------------------
// The three things worth guarding here, in order of how much damage they do
// when wrong:
//   1. Payment must never move the score. That is the anti-pay-to-win rule.
//   2. Unspecified facets must be DROPPED, not credited — otherwise a vague
//      brief becomes everyone's perfect match and outranks a precise one.
//   3. The weights must actually sum to 1, or the "specified facets only"
//      denominator quietly means something else.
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
    ...overrides,
  };
}

describe("RoleMatchWeights", () => {
  it("sums to exactly 1", () => {
    // The specified-facets-only denominator is a weighted MEAN. If the
    // weights summed to anything else, a role that happens to specify every
    // facet would score off-scale while a partial one stayed in range —
    // two roles measured with different rulers.
    const total = Object.values(RoleMatchWeights).reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo(1, 10);
  });

  it("keeps gender and age dominant over the look facets (decision 14)", () => {
    // Height and weight are a brief's finer grain. Either one of gender or
    // age must still outweigh both of them together.
    const look = RoleMatchWeights.height + RoleMatchWeights.weight;
    expect(RoleMatchWeights.gender).toBeGreaterThan(look);
    expect(RoleMatchWeights.age).toBeGreaterThan(look);
  });
});

describe("scoreRoleForTalent — anti-pay-to-win", () => {
  it("is structurally blind to payment", () => {
    // RoleMatchInput has no payStatus / payAmountEgp field, so this is
    // really a compile-time guarantee. The runtime assertion exists to fail
    // loudly if someone ever widens the type: two roles that differ only in
    // what they pay must be indistinguishable to the scorer.
    const talent = makeTalent();
    const wellPaid = { ...makeRole(), payStatus: "PAID", payAmountEgp: 500000 };
    const unpaid = { ...makeRole(), payStatus: "UNPAID", payAmountEgp: null };

    expect(scoreRoleForTalent(wellPaid, talent)).toBe(
      scoreRoleForTalent(unpaid, talent),
    );
  });
});

describe("scoreRoleForTalent — specified-facets-only denominator", () => {
  it("scores a role that specifies nothing but category on category alone", () => {
    // Category matches, everything else is unspecified → 100%, because the
    // only thing the role asked for is satisfied.
    const score = scoreRoleForTalent(makeRole(), makeTalent());
    expect(score).toBe(100);
  });

  it("does not let a vague role outscore a precise one for a perfect fit", () => {
    const talent = makeTalent({ gender: "FEMALE", age: 28 });
    const vague = makeRole();
    const precise = makeRole({ gender: "FEMALE", ageMin: 25, ageMax: 30 });

    // Both are 100 for this talent — the precise role does not lose points
    // for asking, and the vague role does not gain points for staying quiet.
    expect(scoreRoleForTalent(precise, talent)).toBe(100);
    expect(scoreRoleForTalent(vague, talent)).toBe(100);
  });

  it("penalises only the facets the role actually specified", () => {
    // Role specifies gender (0.15) and gets it wrong; everything else is
    // open. Denominator = category 0.28 + gender 0.15 + location 0.10 = 0.53
    // Numerator   = category 0.28 + location 0.10 = 0.38  →  72%
    const score = scoreRoleForTalent(
      makeRole({ gender: "FEMALE" }),
      makeTalent({ gender: "MALE" }),
    );
    expect(score).toBe(72);
  });

  it("drops the age facet entirely when the talent has no usable date of birth", () => {
    // A missing dob is our data gap, not the talent's failing. The facet
    // says nothing rather than scoring zero.
    const role = makeRole({ ageMin: 40, ageMax: 50 });
    expect(scoreRoleForTalent(role, makeTalent({ age: null }))).toBe(100);
    expect(scoreRoleForTalent(role, makeTalent({ age: 30 }))).toBeLessThan(100);
  });
});

describe("scoreRoleForTalent — facets", () => {
  it("gives partial credit for partial skill overlap", () => {
    // 2 of 3 required skills is meaningfully better than 0 of 3, and a
    // binary facet would flatten that away.
    const role = makeRole({ requiredSkills: ["رقص", "غناء", "فروسية"] });
    const two = scoreRoleForTalent(
      role,
      makeTalent({ skills: ["رقص", "غناء"] }),
    );
    const none = scoreRoleForTalent(role, makeTalent({ skills: [] }));
    const all = scoreRoleForTalent(
      role,
      makeTalent({ skills: ["رقص", "غناء", "فروسية"] }),
    );
    expect(none).toBeLessThan(two);
    expect(two).toBeLessThan(all);
    expect(all).toBe(100);
  });

  it("scores an age inside the range and outside it differently", () => {
    const role = makeRole({ ageMin: 25, ageMax: 35 });
    expect(scoreRoleForTalent(role, makeTalent({ age: 30 }))).toBe(100);
    expect(scoreRoleForTalent(role, makeTalent({ age: 50 }))).toBeLessThan(100);
  });

  it("treats an open-ended age bound as satisfied on that side", () => {
    const role = makeRole({ ageMin: 18, ageMax: null });
    expect(scoreRoleForTalent(role, makeTalent({ age: 70 }))).toBe(100);
    expect(scoreRoleForTalent(role, makeTalent({ age: 12 }))).toBeLessThan(100);
  });

  it("drops the location facet from neither side — it is always specified", () => {
    const away = scoreRoleForTalent(
      makeRole({ governorate: "Aswan" }),
      makeTalent({ governorate: "Cairo" }),
    );
    // Denominator = category 0.28 + location 0.10 = 0.38, numerator 0.28 → 74%
    expect(away).toBe(74);
  });

  it("scores a category miss well below a category hit", () => {
    const miss = scoreRoleForTalent(
      makeRole({ categories: ["MODEL"] }),
      makeTalent({ categories: ["ACTOR"] }),
    );
    // Only location survives: 0.10 / 0.38 → 26%
    expect(miss).toBe(26);
  });

  it("matches on ANY overlapping category, not all of them", () => {
    const score = scoreRoleForTalent(
      makeRole({ categories: ["MODEL", "ACTOR"] }),
      makeTalent({ categories: ["ACTOR"] }),
    );
    expect(score).toBe(100);
  });

  // Round 4 set 3 (§1.2): MODEL means any modeling type, and a talent still
  // on MODEL keeps matching a role for one kind.
  it("scores the modeling family with the shared category rule", () => {
    const score = (role: TalentCategory, talent: TalentCategory) =>
      scoreRoleForTalent(
        makeRole({ categories: [role] }),
        makeTalent({ categories: [talent] }),
      );
    expect(score("MODEL", "BEAUTY_MODEL")).toBe(100);
    expect(score("FITNESS_MODEL", "MODEL")).toBe(100);
    expect(score("FASHION_MODEL", "PARTS_MODEL")).toBe(26);
  });
});

// =============================================================================
// Production round 2 (decision 14) — height and weight facets. Same contract
// as age: no range on the role → not scored; no value on the talent → not
// scored (never penalised); otherwise in range 1, out of range 0, bounds
// inclusive and either side open.
// =============================================================================
describe("scoreRoleForTalent — height and weight", () => {
  const tall = { heightMinCm: 170, heightMaxCm: 185 };
  const slim = { weightMinKg: 60, weightMaxKg: 80 };

  it("scores a height inside the range as a full match, bounds included", () => {
    const role = makeRole(tall);
    expect(scoreRoleForTalent(role, makeTalent({ heightCm: 178 }))).toBe(100);
    expect(scoreRoleForTalent(role, makeTalent({ heightCm: 170 }))).toBe(100);
    expect(scoreRoleForTalent(role, makeTalent({ heightCm: 185 }))).toBe(100);
  });

  it("scores a height outside the range as a miss on that facet alone", () => {
    // Denominator = category 0.28 + location 0.10 + height 0.04 = 0.42
    // Numerator   = 0.38 → 90%
    const role = makeRole(tall);
    expect(scoreRoleForTalent(role, makeTalent({ heightCm: 160 }))).toBe(90);
    expect(scoreRoleForTalent(role, makeTalent({ heightCm: 190 }))).toBe(90);
  });

  it("scores weight the same way", () => {
    const role = makeRole(slim);
    expect(scoreRoleForTalent(role, makeTalent({ weightKg: 70 }))).toBe(100);
    expect(scoreRoleForTalent(role, makeTalent({ weightKg: 95 }))).toBe(90);
  });

  it("treats an open-ended bound as satisfied on that side", () => {
    expect(
      scoreRoleForTalent(
        makeRole({ heightMinCm: 175 }),
        makeTalent({ heightCm: 200 }),
      ),
    ).toBe(100);
    expect(
      scoreRoleForTalent(
        makeRole({ weightMaxKg: 70 }),
        makeTalent({ weightKg: 45 }),
      ),
    ).toBe(100);
    expect(
      scoreRoleForTalent(
        makeRole({ weightMaxKg: 70 }),
        makeTalent({ weightKg: 71 }),
      ),
    ).toBe(90);
  });

  it("never penalises a talent who has not given a height or weight", () => {
    const role = makeRole({ ...tall, ...slim });
    expect(
      scoreRoleForTalent(role, makeTalent({ heightCm: null, weightKg: null })),
    ).toBe(100);
  });

  it("does not score a talent's height or weight against a role with no range", () => {
    expect(
      scoreRoleForTalent(
        makeRole(),
        makeTalent({ heightCm: 140, weightKg: 190 }),
      ),
    ).toBe(100);
  });

  it("adds up across every facet a full brief specifies", () => {
    const brief = makeRole({
      requiredSkills: ["رقص شرقي"],
      gender: "FEMALE",
      ageMin: 25,
      ageMax: 35,
      dialects: ["EGYPTIAN"],
      ...tall,
      ...slim,
    });
    const fits = makeTalent({
      gender: "FEMALE",
      skills: ["رقص شرقي"],
      heightCm: 175,
      weightKg: 65,
    });
    expect(scoreRoleForTalent(brief, fits)).toBe(100);
    // Everything but the look: 1 - (0.04 + 0.04) → 92%, still Strong.
    const offLook = { ...fits, heightCm: 160, weightKg: 90 };
    expect(scoreRoleForTalent(brief, offLook)).toBe(92);
    expect(matchTier(scoreRoleForTalent(brief, offLook))).toBe("STRONG");
    // Height alone: 1 - 0.04 → 96%.
    expect(scoreRoleForTalent(brief, { ...fits, heightCm: 160 })).toBe(96);
  });
});

describe("matchTier", () => {
  it("returns NONE for a null score rather than treating it as weak", () => {
    // Null means "no score to show" (no talent profile). A caller that
    // mapped it onto the weak tier would render a discouraging chip on
    // every card for a producer browsing the talent surface.
    expect(matchTier(null)).toBe("NONE");
  });

  it("maps the three bands", () => {
    expect(matchTier(100)).toBe("STRONG");
    expect(matchTier(85)).toBe("STRONG");
    expect(matchTier(84)).toBe("GOOD");
    expect(matchTier(70)).toBe("GOOD");
    expect(matchTier(69)).toBe("NONE");
    expect(matchTier(0)).toBe("NONE");
  });
});

describe("ageFromDob", () => {
  const now = new Date("2026-08-07T00:00:00Z");

  it("does not count a birthday that has not happened yet this year", () => {
    expect(ageFromDob(new Date("2000-08-08T00:00:00Z"), now)).toBe(25);
    expect(ageFromDob(new Date("2000-08-07T00:00:00Z"), now)).toBe(26);
    expect(ageFromDob(new Date("2000-08-06T00:00:00Z"), now)).toBe(26);
  });

  it("returns null for a missing or unusable date", () => {
    expect(ageFromDob(null, now)).toBeNull();
    expect(ageFromDob(undefined, now)).toBeNull();
    expect(ageFromDob(new Date("not a date"), now)).toBeNull();
  });

  it("returns null rather than a negative age for a future date", () => {
    expect(ageFromDob(new Date("2030-01-01T00:00:00Z"), now)).toBeNull();
  });
});

// QA 2026-11-02: gender weighs 0.15, so a role matching on everything else
// scored 85% — "Strong match" — for the other gender. Gender is advisory
// (applying is allowed), but Strong is a promise it cannot keep.
describe("scoreRoleForTalent — gender mismatch is never Strong", () => {
  it("caps a mismatch below the Strong tier however well the rest fits", () => {
    const role = makeRole({
      gender: "FEMALE",
      requiredSkills: ["acting"],
      dialects: ["EGYPTIAN"],
      ageMin: 20,
      ageMax: 40,
    });
    const talent = makeTalent({ gender: "MALE", skills: ["acting"] });
    const pct = scoreRoleForTalent(role, talent);
    expect(matchTier(pct)).not.toBe("STRONG");
  });

  it("still lets a matching gender reach Strong", () => {
    const role = makeRole({ gender: "MALE", requiredSkills: ["acting"] });
    const talent = makeTalent({ gender: "MALE", skills: ["acting"] });
    expect(matchTier(scoreRoleForTalent(role, talent))).toBe("STRONG");
  });
});
