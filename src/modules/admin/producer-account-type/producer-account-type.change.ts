import type { ProducerAccountType } from "@prisma/client";

import type { ProducerAccountTypeTaxonomyView } from "@shared";

// =============================================================================
// What an admin account-type write hands back: the fresh full list for the
// response, plus the audit row's subject and before/after.
// =============================================================================

/** AuditLog.action values written by the producer account type admin. */
export const PRODUCER_ACCOUNT_TYPE_AUDIT_ACTIONS = {
  TYPE_CREATE: "admin.producer_account_type_create",
  TYPE_UPDATE: "admin.producer_account_type_update",
  TYPES_REORDER: "admin.producer_account_types_reorder",
} as const satisfies Record<string, string>;
export type ProducerAccountTypeAuditAction =
  (typeof PRODUCER_ACCOUNT_TYPE_AUDIT_ACTIONS)[keyof typeof PRODUCER_ACCOUNT_TYPE_AUDIT_ACTIONS];

/** AuditLog.subjectType values. A reorder is about the whole group. */
export const PRODUCER_ACCOUNT_TYPE_AUDIT_SUBJECTS = {
  TYPE: "producer_account_type",
  GROUP: "producer_account_group",
} as const satisfies Record<string, string>;
export type ProducerAccountTypeAuditSubject =
  (typeof PRODUCER_ACCOUNT_TYPE_AUDIT_SUBJECTS)[keyof typeof PRODUCER_ACCOUNT_TYPE_AUDIT_SUBJECTS];

export interface ProducerAccountTypeChange {
  readonly taxonomy: ProducerAccountTypeTaxonomyView;
  /** False for a no-op (same labels / state / order): nothing to audit. */
  readonly changed: boolean;
  readonly subjectType: ProducerAccountTypeAuditSubject;
  readonly subjectId: string;
  /** `before` / `after` (null on create). */
  readonly params: Readonly<Record<string, unknown>>;
}

/** The audit payload: the type itself. */
export function accountTypeSnapshot(
  type: ProducerAccountType,
): Record<string, unknown> {
  return {
    key: type.key,
    group: type.group,
    label: { ar: type.labelAr, en: type.labelEn },
    archived: type.archivedAt !== null,
  };
}
