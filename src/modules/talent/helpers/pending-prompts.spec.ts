import {
  answeredTalentPrompts,
  pendingTalentPrompts,
  type PromptTalent,
} from "./pending-prompts";

// =============================================================================
// Round 4 set 3 (decision 5, contract §1.3): which one-time prompts a talent
// still has, worked out from the profile as it is right now.
// =============================================================================

function talent(overrides: Partial<PromptTalent> = {}): PromptTalent {
  return {
    categories: ["ACTOR"],
    dismissedPrompts: [],
    voiceActingBackFlaggedAt: null,
    ...overrides,
  };
}

const FLAGGED_AT = new Date("2026-12-16T10:00:00.000Z");

describe("pendingTalentPrompts", () => {
  it("has nothing pending for an ordinary profile", () => {
    expect(pendingTalentPrompts(talent())).toEqual([]);
  });

  it("asks MODELING_KIND while the categories hold MODEL", () => {
    expect(
      pendingTalentPrompts(talent({ categories: ["ACTOR", "MODEL"] })),
    ).toEqual(["MODELING_KIND"]);
  });

  it("clears MODELING_KIND once MODEL is replaced by a kind", () => {
    expect(
      pendingTalentPrompts(talent({ categories: ["FASHION_MODEL"] })),
    ).toEqual([]);
  });

  it("asks VOICE_ACTING_BACK of a flagged talent without VOICE_OVER", () => {
    expect(
      pendingTalentPrompts(talent({ voiceActingBackFlaggedAt: FLAGGED_AT })),
    ).toEqual(["VOICE_ACTING_BACK"]);
  });

  it("clears VOICE_ACTING_BACK once VOICE_OVER is added", () => {
    expect(
      pendingTalentPrompts(
        talent({
          categories: ["ACTOR", "VOICE_OVER"],
          voiceActingBackFlaggedAt: FLAGGED_AT,
        }),
      ),
    ).toEqual([]);
  });

  it("never asks VOICE_ACTING_BACK of a talent the migration did not flag", () => {
    expect(pendingTalentPrompts(talent({ categories: ["EXTRA"] }))).toEqual([]);
  });

  it("keeps a dismissed prompt away for good", () => {
    expect(
      pendingTalentPrompts(
        talent({
          categories: ["MODEL"],
          voiceActingBackFlaggedAt: FLAGGED_AT,
          dismissedPrompts: ["MODELING_KIND"],
        }),
      ),
    ).toEqual(["VOICE_ACTING_BACK"]);
    expect(
      pendingTalentPrompts(
        talent({
          categories: ["MODEL"],
          voiceActingBackFlaggedAt: FLAGGED_AT,
          dismissedPrompts: ["VOICE_ACTING_BACK", "MODELING_KIND"],
        }),
      ),
    ).toEqual([]);
  });

  it("lists both in TalentPromptValues order", () => {
    expect(
      pendingTalentPrompts(
        talent({
          categories: ["MODEL", "ACTOR"],
          voiceActingBackFlaggedAt: FLAGGED_AT,
        }),
      ),
    ).toEqual(["MODELING_KIND", "VOICE_ACTING_BACK"]);
  });

  it("tolerates rows read without the new columns", () => {
    expect(
      pendingTalentPrompts({
        categories: ["MODEL"],
        dismissedPrompts: undefined,
        voiceActingBackFlaggedAt: undefined,
      }),
    ).toEqual(["MODELING_KIND"]);
  });
});

describe("answeredTalentPrompts", () => {
  it("records MODELING_KIND once MODEL is replaced by a kind", () => {
    expect(
      answeredTalentPrompts(talent({ categories: ["ACTOR", "MODEL"] }), [
        "ACTOR",
        "FASHION_MODEL",
      ]),
    ).toEqual(["MODELING_KIND"]);
  });

  it("records VOICE_ACTING_BACK once a flagged talent adds VOICE_OVER", () => {
    expect(
      answeredTalentPrompts(talent({ voiceActingBackFlaggedAt: FLAGGED_AT }), [
        "ACTOR",
        "VOICE_OVER",
      ]),
    ).toEqual(["VOICE_ACTING_BACK"]);
  });

  it("records both when one write answers both", () => {
    expect(
      answeredTalentPrompts(
        talent({
          categories: ["MODEL"],
          voiceActingBackFlaggedAt: FLAGGED_AT,
        }),
        ["BEAUTY_MODEL", "VOICE_OVER"],
      ),
    ).toEqual(["MODELING_KIND", "VOICE_ACTING_BACK"]);
  });

  it("records nothing while the write leaves a prompt open", () => {
    expect(
      answeredTalentPrompts(
        talent({
          categories: ["MODEL"],
          voiceActingBackFlaggedAt: FLAGGED_AT,
        }),
        ["MODEL", "ACTOR"],
      ),
    ).toEqual([]);
  });

  it("records nothing that was not pending (unflagged, or already handled)", () => {
    expect(
      answeredTalentPrompts(talent(), ["VOICE_OVER", "FASHION_MODEL"]),
    ).toEqual([]);
    expect(
      answeredTalentPrompts(
        talent({
          categories: ["MODEL"],
          voiceActingBackFlaggedAt: FLAGGED_AT,
          dismissedPrompts: ["MODELING_KIND", "VOICE_ACTING_BACK"],
        }),
        ["FITNESS_MODEL", "VOICE_OVER"],
      ),
    ).toEqual([]);
  });

  it("reads legacy values on the way in, as the profile does", () => {
    // PRESENTER reads as CONTENT_CREATOR, so MODEL is gone.
    expect(
      answeredTalentPrompts(talent({ categories: ["MODEL"] }), ["PRESENTER"]),
    ).toEqual(["MODELING_KIND"]);
  });
});
