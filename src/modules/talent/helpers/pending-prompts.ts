import {
  ANY_MODELING_CATEGORY,
  normalizeTalentCategories,
  TalentPromptValues,
  type TalentCategory,
  type TalentPrompt,
} from "@shared";

// =============================================================================
// One-time prompts (round 4 set 3, decision 5; contract §1.3).
// -----------------------------------------------------------------------------
// Worked out on every owner read from the profile as it is, so a prompt clears
// by itself the moment the talent answers it (a PATCH of `categories`), and a
// dismissal (POST /v1/talents/me/prompts/:prompt/dismiss) keeps it away for
// good, on every device:
//   - MODELING_KIND     — the categories hold MODEL ("which kind of modeling?").
//   - VOICE_ACTING_BACK — migration 20261216100000_r4s3_talent_types flagged the
//                         talent (they held a voice skill round 3 archived) and
//                         VOICE_OVER is not among their categories.
// =============================================================================

/** The profile columns the rule reads. */
export interface PromptTalent {
  readonly categories: readonly string[];
  /** Undefined on rows read before the column existed: nothing dismissed. */
  readonly dismissedPrompts?: readonly string[] | null;
  readonly voiceActingBackFlaggedAt?: Date | null;
}

/** The type VOICE_ACTING_BACK asks the talent to add. */
const VOICE_ACTING: TalentCategory = "VOICE_OVER";

/** Pending prompts, in TalentPromptValues order. */
export function pendingTalentPrompts(talent: PromptTalent): TalentPrompt[] {
  const categories = normalizeTalentCategories(talent.categories);
  const dismissed = new Set(talent.dismissedPrompts ?? []);
  const asks: Record<TalentPrompt, boolean> = {
    MODELING_KIND: categories.includes(ANY_MODELING_CATEGORY),
    VOICE_ACTING_BACK:
      Boolean(talent.voiceActingBackFlaggedAt) &&
      !categories.includes(VOICE_ACTING),
  };
  return TalentPromptValues.filter(
    (prompt) => asks[prompt] && !dismissed.has(prompt),
  );
}
