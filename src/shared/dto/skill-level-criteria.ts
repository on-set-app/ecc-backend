import { z } from "zod";

import { SKILL_LEVELS, type SkillLevelScale } from "../taxonomy/skills";

// =============================================================================
// UX phase B3a — level criteria: a role's minimum levels and the talent
// search's level filters, one field per level list. Each field names a scale
// and takes one of its current rungs (a stored Arabic level value, as in
// GET /v1/taxonomy/skills levelScales[].levels). The rule is "at least": a
// talent meets it with a skill pick on that scale at that rung or higher,
// a legacy level ranked as its rung (LEGACY_SKILL_LEVELS).
// =============================================================================

export const SKILL_LEVEL_CRITERIA = {
  languageLevel: "LANG",
  experienceLevel: "PRO",
  professionalLevel: "BACKGROUND",
  licenceLevel: "LICENCE",
  stuntLevel: "STUNT",
  accentLevel: "ACCENT",
} as const satisfies Record<string, SkillLevelScale>;
export type SkillLevelCriterion = keyof typeof SKILL_LEVEL_CRITERIA;
export const SkillLevelCriterionValues = Object.keys(
  SKILL_LEVEL_CRITERIA,
) as SkillLevelCriterion[];

/** The criteria a role sets (null = any) or a search applies. */
export type SkillLevelCriteria = {
  readonly [K in SkillLevelCriterion]?: string | null;
};

/** A current rung of `scale`; legacy levels are refused. */
function rungOf(scale: SkillLevelScale) {
  const rungs = SKILL_LEVELS[scale].ar;
  return z.string().refine((value) => rungs.includes(value), {
    message: `must be one of: ${rungs.join(", ")}`,
  });
}

export const SkillLevelCriteriaFields = {
  languageLevel: rungOf(SKILL_LEVEL_CRITERIA.languageLevel),
  experienceLevel: rungOf(SKILL_LEVEL_CRITERIA.experienceLevel),
  professionalLevel: rungOf(SKILL_LEVEL_CRITERIA.professionalLevel),
  licenceLevel: rungOf(SKILL_LEVEL_CRITERIA.licenceLevel),
  stuntLevel: rungOf(SKILL_LEVEL_CRITERIA.stuntLevel),
  accentLevel: rungOf(SKILL_LEVEL_CRITERIA.accentLevel),
} as const;
