import type { SkillTaxonomyView } from "@shared";
import type { Skill, SkillGroup, SkillSection } from "@prisma/client";

import { sectionTitle } from "../../skill-taxonomy/skill-taxonomy.mapper";

// =============================================================================
// What an admin taxonomy write hands back: the fresh full taxonomy for the
// response, plus the audit row's subject and before/after.
// =============================================================================

/** AuditLog.action values written by the taxonomy admin. */
export const SKILL_TAXONOMY_AUDIT_ACTIONS = {
  GROUP_CREATE: "admin.skill_group_create",
  GROUP_UPDATE: "admin.skill_group_update",
  GROUP_DELETE: "admin.skill_group_delete",
  GROUPS_REORDER: "admin.skill_groups_reorder",
  SECTION_CREATE: "admin.skill_section_create",
  SECTION_UPDATE: "admin.skill_section_update",
  SECTION_DELETE: "admin.skill_section_delete",
  SECTIONS_REORDER: "admin.skill_sections_reorder",
  SKILL_CREATE: "admin.skill_create",
  SKILL_UPDATE: "admin.skill_update",
  SKILL_DELETE: "admin.skill_delete",
  SKILLS_REORDER: "admin.skills_reorder",
} as const satisfies Record<string, string>;
export type SkillTaxonomyAuditAction =
  (typeof SKILL_TAXONOMY_AUDIT_ACTIONS)[keyof typeof SKILL_TAXONOMY_AUDIT_ACTIONS];

/** AuditLog.subjectType values. A group reorder is about the whole taxonomy. */
export const SKILL_TAXONOMY_AUDIT_SUBJECTS = {
  TAXONOMY: "skill_taxonomy",
  GROUP: "skill_group",
  SECTION: "skill_section",
  SKILL: "skill",
} as const satisfies Record<string, string>;
export type SkillTaxonomyAuditSubject =
  (typeof SKILL_TAXONOMY_AUDIT_SUBJECTS)[keyof typeof SKILL_TAXONOMY_AUDIT_SUBJECTS];

/** subjectId of a group reorder (it has no single node). */
export const SKILL_TAXONOMY_GROUPS_SUBJECT_ID = "groups";

export interface SkillTaxonomyChange {
  readonly taxonomy: SkillTaxonomyView;
  readonly subjectType: SkillTaxonomyAuditSubject;
  readonly subjectId: string;
  /** `before` / `after` (null on create / delete), plus side effects. */
  readonly params: Readonly<Record<string, unknown>>;
}

/** The audit payload is the node itself, never its children. */
export function groupSnapshot(group: SkillGroup): Record<string, unknown> {
  return {
    slug: group.slug,
    icon: group.icon,
    name: { ar: group.nameAr, en: group.nameEn },
    audience: group.audience,
    archived: group.archivedAt !== null,
  };
}

export function sectionSnapshot(
  section: SkillSection,
): Record<string, unknown> {
  return {
    groupId: section.groupId,
    title: sectionTitle(section),
    levels: section.levels,
  };
}

export function skillSnapshot(skill: Skill): Record<string, unknown> {
  return {
    value: skill.value,
    label: { ar: skill.labelAr, en: skill.labelEn },
    sectionId: skill.sectionId,
    warn: skill.warn,
    hideForKids: skill.hideForKids,
    archived: skill.archivedAt !== null,
  };
}

/** archived flag → archivedAt: keep the original stamp when already archived. */
export function archivedAtFor(
  archived: boolean | undefined,
  current: Date | null,
  now: Date,
): Date | null | undefined {
  if (archived === undefined) return undefined;
  if (!archived) return null;
  return current ?? now;
}
