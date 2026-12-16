import type { ProjectTypeTaxonomyView } from "@shared";
import type { ProjectTypeEntry, ProjectTypeGroup } from "@prisma/client";

// =============================================================================
// What an admin project type write hands back: the fresh full list for the
// response, plus the audit row's subject and before/after.
// =============================================================================

/** AuditLog.action values written by the project type admin. */
export const PROJECT_TYPE_AUDIT_ACTIONS = {
  GROUP_CREATE: "admin.project_type_group_create",
  GROUP_UPDATE: "admin.project_type_group_update",
  GROUPS_REORDER: "admin.project_type_groups_reorder",
  TYPE_CREATE: "admin.project_type_create",
  TYPE_UPDATE: "admin.project_type_update",
  TYPES_REORDER: "admin.project_types_reorder",
} as const satisfies Record<string, string>;
export type ProjectTypeAuditAction =
  (typeof PROJECT_TYPE_AUDIT_ACTIONS)[keyof typeof PROJECT_TYPE_AUDIT_ACTIONS];

/** AuditLog.subjectType values. A group reorder is about the whole list. */
export const PROJECT_TYPE_AUDIT_SUBJECTS = {
  TAXONOMY: "project_type_taxonomy",
  GROUP: "project_type_group",
  TYPE: "project_type",
} as const satisfies Record<string, string>;
export type ProjectTypeAuditSubject =
  (typeof PROJECT_TYPE_AUDIT_SUBJECTS)[keyof typeof PROJECT_TYPE_AUDIT_SUBJECTS];

/** subjectId of a group reorder (it has no single node). */
export const PROJECT_TYPE_GROUPS_SUBJECT_ID = "groups";

export interface ProjectTypeChange {
  readonly taxonomy: ProjectTypeTaxonomyView;
  readonly subjectType: ProjectTypeAuditSubject;
  readonly subjectId: string;
  /** `before` / `after` (null on create), plus side effects. */
  readonly params: Readonly<Record<string, unknown>>;
}

/** The audit payload is the node itself, never its children. */
export function projectTypeGroupSnapshot(
  group: ProjectTypeGroup,
): Record<string, unknown> {
  return {
    slug: group.slug,
    name: { ar: group.nameAr, en: group.nameEn },
    archived: group.archivedAt !== null,
  };
}

export function projectTypeSnapshot(
  type: ProjectTypeEntry,
): Record<string, unknown> {
  return {
    key: type.key,
    label: { ar: type.labelAr, en: type.labelEn },
    legacyType: type.legacyType,
    groupId: type.groupId,
    archived: type.archivedAt !== null,
  };
}
