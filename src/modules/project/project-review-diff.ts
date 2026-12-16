import type { ProjectReviewChange } from "@shared";

import type { ProjectWithRoles } from "./project.mapper";

// =============================================================================
// Re-review diff (QA 2026-11-02). On approval the admin path stores what was
// approved (`Project.approvedSnapshot`); when the producer's edit sends a
// live project back to review, the reviewer sees exactly what changed since.
// Pure functions — no I/O — so the shape is unit-tested in isolation.
// =============================================================================

const PROJECT_FIELDS = [
  "title",
  "type",
  // Round 4 set 3. Compared only when the snapshot has it (see below).
  "typeKey",
  "description",
  "coverUrl",
  "city",
  "governorate",
  "addressLine",
  "shootStart",
  "shootEnd",
  "shootDays",
  "applyDeadline",
] as const;

/**
 * Fields that never read null, added after snapshots were first written: a
 * snapshot approved before one existed has no entry for it, and comparing
 * would show a phantom change. They are compared only when the snapshot
 * holds them (its `type` covers the old approval).
 */
const PROJECT_FIELDS_SINCE_SNAPSHOTS: ReadonlySet<string> = new Set([
  "typeKey",
]);

const ROLE_FIELDS = [
  "title",
  "headcount",
  "gender",
  "ageMin",
  "ageMax",
  // Decision 14. Snapshots approved before these existed read them as null,
  // which equals an unset range — so old approvals show no phantom change.
  "heightMinCm",
  "heightMaxCm",
  "weightMinKg",
  "weightMaxKg",
  "categories",
  "payStatus",
  "payAmountEgp",
  "description",
  "requiredSkills",
  "dialects",
] as const;

type Scalar = string | null;

export interface ApprovedSnapshot {
  readonly version: 1;
  /** ISO time of the approval this snapshot records. */
  readonly approvedAt: string;
  readonly fields: Record<string, Scalar>;
  readonly roles: Record<string, Record<string, Scalar>>;
}

const SNAPSHOT_VERSION = 1;

function scalar(value: unknown): Scalar {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.length ? value.join(", ") : null;
  return String(value);
}

function pick<T extends object>(
  source: T,
  keys: readonly string[],
): Record<string, Scalar> {
  const record = source as Record<string, unknown>;
  return Object.fromEntries(keys.map((k) => [k, scalar(record[k])]));
}

export function buildApprovedSnapshot(
  project: ProjectWithRoles,
  approvedAt: Date,
): ApprovedSnapshot {
  return {
    version: SNAPSHOT_VERSION,
    approvedAt: approvedAt.toISOString(),
    fields: pick(project, PROJECT_FIELDS),
    roles: Object.fromEntries(
      project.roles.map((role) => [
        role.id,
        pick(
          {
            ...role,
            categories: role.categories?.length
              ? role.categories
              : [role.category],
          },
          ROLE_FIELDS,
        ),
      ]),
    ),
  };
}

export function parseApprovedSnapshot(raw: unknown): ApprovedSnapshot | null {
  if (typeof raw !== "object" || raw === null) return null;
  const candidate = raw as Partial<ApprovedSnapshot>;
  if (
    candidate.version !== SNAPSHOT_VERSION ||
    typeof candidate.approvedAt !== "string" ||
    typeof candidate.fields !== "object" ||
    typeof candidate.roles !== "object"
  ) {
    return null;
  }
  return candidate as ApprovedSnapshot;
}

/** Field-level changes between the last approval and the current row. */
export function diffAgainstSnapshot(
  snapshot: ApprovedSnapshot,
  project: ProjectWithRoles,
): ProjectReviewChange[] {
  const current = buildApprovedSnapshot(project, new Date(snapshot.approvedAt));
  const changes: ProjectReviewChange[] = [];

  for (const field of PROJECT_FIELDS) {
    if (
      PROJECT_FIELDS_SINCE_SNAPSHOTS.has(field) &&
      !(field in snapshot.fields)
    )
      continue;
    const before = snapshot.fields[field] ?? null;
    const after = current.fields[field] ?? null;
    if (before !== after) changes.push({ field, before, after });
  }

  for (const [roleId, after] of Object.entries(current.roles)) {
    const before = snapshot.roles[roleId];
    if (!before) {
      changes.push({
        field: `roles[${after.title}]`,
        before: null,
        after: "added",
      });
      continue;
    }
    for (const field of ROLE_FIELDS) {
      if ((before[field] ?? null) !== (after[field] ?? null)) {
        changes.push({
          field: `roles[${before.title}].${field}`,
          before: before[field] ?? null,
          after: after[field] ?? null,
        });
      }
    }
  }
  for (const [roleId, before] of Object.entries(snapshot.roles)) {
    if (!current.roles[roleId]) {
      changes.push({
        field: `roles[${before.title}]`,
        before: "present",
        after: "removed",
      });
    }
  }
  return changes;
}
