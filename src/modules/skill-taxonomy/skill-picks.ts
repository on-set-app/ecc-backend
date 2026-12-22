import { Injectable } from "@nestjs/common";

import {
  SKILL_LEVEL_SCALES_KEPT_WHEN_OMITTED,
  SkillPick,
  skillLevelsAccepted,
  type SkillIndexEntry,
  type SkillLevelScale,
  type SkillPickInput,
} from "@shared";

import { ValidationError } from "../../common/errors/app-error";

import { SkillTaxonomyService } from "./skill-taxonomy.service";

// =============================================================================
// Talent skill picks against the LIVE taxonomy (round 3, decision 4). The
// shared SkillsDetailedInput only checks shape; what is a known skill, which
// level scale it takes and whether it is still offered is database data.
//
//   unknown skill        → refused, unless the talent already holds it
//                          (legacy free-text bucket: kept, never leveled)
//   archived skill       → refused as a NEW pick; a held pick is kept
//   level                → must be on the skill's section scale
//
// Round 4 set 3 — what a valid pick stores (SkillPickInput):
//   level string         → that level
//   level null           → no level (clears a stored one)
//   level absent         → no level, except on a BACKGROUND / LICENCE
//                          section: the stored level stays, so a set-2 build
//                          that drops levels it can't show doesn't wipe them
// =============================================================================

export const SKILL_PICKS_FIELD = "skillsDetailed";

export interface SkillPickIssue {
  code: "custom";
  path: (string | number)[];
  message: string;
}

/** The stored side of a talent's picks. */
export interface StoredSkillPicksSource {
  readonly skills: readonly string[];
  /** jsonb [{skill, level?}]; anything else reads as no picks. */
  readonly skillsDetailed: unknown;
}

const KEPT_WHEN_OMITTED: ReadonlySet<SkillLevelScale> = new Set(
  SKILL_LEVEL_SCALES_KEPT_WHEN_OMITTED,
);

function issue(
  index: number,
  key: "skill" | "level",
  message: string,
): SkillPickIssue {
  return { code: "custom", path: [SKILL_PICKS_FIELD, index, key], message };
}

// UX phase B3a: a legacy level (LEGACY_SKILL_LEVELS) is still on its scale.
function isOnScale(scale: SkillLevelScale, level: string): boolean {
  return skillLevelsAccepted(scale).includes(level);
}

function levelIssue(
  pick: SkillPickInput,
  position: number,
  entry: SkillIndexEntry | undefined,
): SkillPickIssue | null {
  if (pick.level === undefined || pick.level === null) return null;
  if (!entry?.levels) {
    return issue(
      position,
      "level",
      "this skill does not take a proficiency level",
    );
  }
  return isOnScale(entry.levels, pick.level)
    ? null
    : issue(
        position,
        "level",
        `level is not part of the ${entry.levels} scale`,
      );
}

/** Stored picks; bad historical jsonb reads as none (never throws). */
export function storedSkillPicks(profile: StoredSkillPicksSource): SkillPick[] {
  const parsed = SkillPick.array().safeParse(profile.skillsDetailed);
  return parsed.success ? parsed.data : [];
}

/**
 * Skill values a talent already holds — legacy free text and archived skills
 * among them stay valid in their picks. Both columns count: old clients wrote
 * `skills` directly.
 */
export function heldSkillValues(profile: StoredSkillPicksSource): string[] {
  return [
    ...profile.skills,
    ...storedSkillPicks(profile).map((pick) => pick.skill),
  ];
}

/** Every problem with `picks`, in order; `held` = values the talent already has. */
export function findSkillPickIssues(
  picks: readonly SkillPickInput[],
  index: ReadonlyMap<string, SkillIndexEntry>,
  held: ReadonlySet<string>,
): SkillPickIssue[] {
  const issues: SkillPickIssue[] = [];
  picks.forEach((pick, position) => {
    const entry = index.get(pick.skill);
    const isHeld = held.has(pick.skill);
    if (!entry && !isHeld) {
      issues.push(issue(position, "skill", `unknown skill ${pick.skill}`));
      return;
    }
    if (entry?.archived && !isHeld) {
      issues.push(
        issue(position, "skill", `skill ${pick.skill} is no longer offered`),
      );
      return;
    }
    const level = levelIssue(pick, position, entry);
    if (level) issues.push(level);
  });
  return issues;
}

/** The stored level an omitted one keeps, or undefined. */
function keptLevel(
  entry: SkillIndexEntry | undefined,
  storedLevel: string | undefined,
): string | undefined {
  const scale = entry?.levels;
  if (!scale || !KEPT_WHEN_OMITTED.has(scale) || storedLevel === undefined) {
    return undefined;
  }
  return isOnScale(scale, storedLevel) ? storedLevel : undefined;
}

/**
 * What to store for already-validated `picks`, given the talent's `stored`
 * picks (none on create). Never stores a null level.
 */
export function resolveSkillPicks(
  picks: readonly SkillPickInput[],
  index: ReadonlyMap<string, SkillIndexEntry>,
  stored: readonly SkillPick[],
): SkillPick[] {
  const storedLevels = new Map(stored.map((p) => [p.skill, p.level]));
  return picks.map((pick) => {
    const level =
      pick.level === undefined
        ? keptLevel(index.get(pick.skill), storedLevels.get(pick.skill))
        : (pick.level ?? undefined);
    return level === undefined
      ? { skill: pick.skill }
      : { skill: pick.skill, level };
  });
}

@Injectable()
export class SkillPickValidator {
  constructor(private readonly taxonomy: SkillTaxonomyService) {}

  /**
   * Checks `picks` against the live taxonomy and returns the picks to store.
   * `current` is the profile being edited (null on create). 400
   * VALIDATION_FAILED names the first bad field and lists every issue.
   */
  async resolve(
    picks: readonly SkillPickInput[],
    current: StoredSkillPicksSource | null,
  ): Promise<SkillPick[]> {
    const index = await this.taxonomy.index();
    const issues = findSkillPickIssues(
      picks,
      index,
      new Set(current ? heldSkillValues(current) : []),
    );
    const first = issues[0];
    if (first) {
      throw new ValidationError("Request validation failed", first.message, {
        field: first.path.join("."),
        issues,
      });
    }
    return resolveSkillPicks(
      picks,
      index,
      current ? storedSkillPicks(current) : [],
    );
  }
}
