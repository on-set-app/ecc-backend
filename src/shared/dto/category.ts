import { z } from "zod";

import {
  coerceTalentCategory,
  TalentCategoryInputValues,
  type TalentCategory,
} from "../enums";

// =============================================================================
// Talent-category INPUT boundary (ON-SET Phase 2).
// -----------------------------------------------------------------------------
// Shipped mobile clients may still send the legacy categories
// (DANCER/SINGER/PRESENTER/PROMOTER). Every input site accepts the full
// legacy+canonical union and transforms to canonical, so nothing past the
// DTO layer ever sees a legacy value. OUTPUT views keep
// z.enum(TalentCategoryValues) — the API only ever emits canonical.
// Round 4 set 3: VOICE_OVER is canonical again and stays VOICE_OVER (round 3
// coerced it to ACTOR); MODEL, which set-2 builds still offer, stays MODEL.
// =============================================================================

export const TalentCategoryField = z
  .enum(TalentCategoryInputValues)
  // Enum-validated ⇒ coerceTalentCategory always resolves; the cast just
  // keeps the inferred output type narrow.
  .transform((value) => coerceTalentCategory(value) as TalentCategory);
