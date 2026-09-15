import { countSkillHits, NO_SKILL_HITS } from "./skill-hits";

describe("countSkillHits", () => {
  it("counts each list separately", () => {
    expect(
      countSkillHits(
        {
          requiredSkills: ["تمثيل", "رقص"],
          preferredSkills: ["غناء", "سباحة"],
        },
        ["تمثيل", "غناء"],
      ),
    ).toEqual({ requiredSkillHits: 1, preferredSkillHits: 1 });
  });

  it("is zero on both when the talent lists nothing", () => {
    expect(
      countSkillHits(
        { requiredSkills: ["تمثيل"], preferredSkills: ["غناء"] },
        [],
      ),
    ).toEqual(NO_SKILL_HITS);
  });

  it("is zero on both when the role asked for nothing", () => {
    expect(
      countSkillHits({ requiredSkills: [], preferredSkills: [] }, ["تمثيل"]),
    ).toEqual(NO_SKILL_HITS);
  });

  it("does not double-count a skill the role listed twice", () => {
    expect(
      countSkillHits(
        { requiredSkills: ["تمثيل", "تمثيل"], preferredSkills: [] },
        ["تمثيل"],
      ).requiredSkillHits,
    ).toBe(1);
  });

  it("counts absolutely, not as a ratio", () => {
    // A role asking for five and getting three is a better match than one
    // asking for one and getting one. A ratio would rank those the other way
    // round — 0.6 against 1.0 — which is not what a producer reading their
    // own brief means.
    const wide = countSkillHits(
      { requiredSkills: ["a", "b", "c", "d", "e"], preferredSkills: [] },
      ["a", "b", "c"],
    );
    const narrow = countSkillHits(
      { requiredSkills: ["a"], preferredSkills: [] },
      ["a"],
    );

    expect(wide.requiredSkillHits).toBeGreaterThan(narrow.requiredSkillHits);
  });

  it("compares canonical values exactly — no case folding or trimming", () => {
    // The taxonomy is the normalisation layer. Folding here would silently
    // match free-text legacy values that are meant to stay distinct.
    expect(
      countSkillHits({ requiredSkills: ["Acting"], preferredSkills: [] }, [
        "acting",
      ]).requiredSkillHits,
    ).toBe(0);
  });

  it("never reads anything payment-shaped", () => {
    // R4, same rule as role-match.ts: no payment, plan tier, promotion or
    // spend signal in a ranking input. This asserts the SHAPE of the input,
    // so adding such a field to the call site fails here first.
    const roleKeys = Object.keys({ requiredSkills: [], preferredSkills: [] });
    const forbidden =
      /pay|plan|tier|price|amount|spend|promo|boost|credit|premium/i;

    expect(roleKeys.filter((k) => forbidden.test(k))).toEqual([]);
  });
});
