// =============================================================================
// Skill hits (ON-SET Phase 9) — how much of what a role asked for a talent
// listed. Mirrored to the mobile tree.
// -----------------------------------------------------------------------------
// ⚠️ This produces SORT KEYS for the producer's applicant order. The same rule
// that governs role-match.ts governs it: the inputs are, exhaustively, the
// role's two skill lists and the talent's own skills. No payment, plan tier,
// promotion or spend signal may be added — not "as a tiebreak", not "behind a
// flag". If a future phase sells placement it belongs in a separately
// labelled surface a producer can see is paid for.
//
// Neither list BLOCKS an application. That is a product decision made in
// Phase 9, and the reason is the weaker party: self-reported skill lists are
// noisy, so a hard filter shuts a capable talent out of work over a box they
// never ticked, silently, with no way to find out why. Ranking says the same
// thing to the producer without costing anyone a job.
// =============================================================================

export interface SkillHits {
  /** How many of the role's required skills the talent lists. */
  readonly requiredSkillHits: number;
  /** How many of the role's preferred skills the talent lists. */
  readonly preferredSkillHits: number;
}

export const NO_SKILL_HITS: SkillHits = {
  requiredSkillHits: 0,
  preferredSkillHits: 0,
};

function overlap(want: readonly string[], have: ReadonlySet<string>): number {
  if (want.length === 0) return 0;
  // Deduplicated: a role listing the same skill twice must not score twice.
  // Skill values are canonical Arabic strings compared exactly — the
  // taxonomy is the normalisation layer, so nothing is case-folded here.
  return new Set(want).size === want.length
    ? want.filter((skill) => have.has(skill)).length
    : [...new Set(want)].filter((skill) => have.has(skill)).length;
}

/**
 * Count the overlaps, for storing on the application row.
 *
 * Absolute counts, not ratios. A role asking for five skills and getting
 * three is a better match than one asking for one and getting one, and a
 * ratio would rank those the other way around — 0.6 against 1.0 — which is
 * not what a producer reading their own brief means.
 */
export function countSkillHits(
  role: {
    readonly requiredSkills: readonly string[];
    readonly preferredSkills: readonly string[];
  },
  talentSkills: readonly string[],
): SkillHits {
  if (talentSkills.length === 0) return NO_SKILL_HITS;
  const have = new Set(talentSkills);
  return {
    requiredSkillHits: overlap(role.requiredSkills, have),
    preferredSkillHits: overlap(role.preferredSkills, have),
  };
}
