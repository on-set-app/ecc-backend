import { Injectable } from "@nestjs/common";

import { SKILL_LEVELS, type SkillIndexEntry, type SkillPick } from "@shared";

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
// =============================================================================

export const SKILL_PICKS_FIELD = "skillsDetailed";

export interface SkillPickIssue {
  code: "custom";
  path: (string | number)[];
  message: string;
}

function issue(
  index: number,
  key: "skill" | "level",
  message: string,
): SkillPickIssue {
  return { code: "custom", path: [SKILL_PICKS_FIELD, index, key], message };
}

function levelIssue(
  pick: SkillPick,
  position: number,
  entry: SkillIndexEntry | undefined,
): SkillPickIssue | null {
  if (pick.level === undefined) return null;
  if (!entry?.levels) {
    return issue(
      position,
      "level",
      "this skill does not take a proficiency level",
    );
  }
  return SKILL_LEVELS[entry.levels].ar.includes(pick.level)
    ? null
    : issue(
        position,
        "level",
        `level is not part of the ${entry.levels} scale`,
      );
}

/** Every problem with `picks`, in order; `held` = values the talent already has. */
export function findSkillPickIssues(
  picks: readonly SkillPick[],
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

@Injectable()
export class SkillPickValidator {
  constructor(private readonly taxonomy: SkillTaxonomyService) {}

  /** 400 VALIDATION_FAILED naming the first bad field, every issue listed. */
  async assertValid(
    picks: readonly SkillPick[],
    held: Iterable<string>,
  ): Promise<void> {
    const issues = findSkillPickIssues(
      picks,
      await this.taxonomy.index(),
      new Set(held),
    );
    const first = issues[0];
    if (!first) return;
    throw new ValidationError("Request validation failed", first.message, {
      field: first.path.join("."),
      issues,
    });
  }
}
