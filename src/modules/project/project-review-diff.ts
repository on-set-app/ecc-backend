import {
  LEGACY_PROJECT_TYPE_MAP,
  ProjectTypeValues,
  type ProjectReviewChange,
  type ProjectType,
} from "@shared";

import type { ProjectWithRoles } from "./project.mapper";
import { ROLE_CRITERIA_KEYS } from "./role-criteria";

// =============================================================================
// Re-review diff (QA 2026-11-02). On approval the admin path stores what was
// approved (`Project.approvedSnapshot`); when the producer's edit sends a
// live project back to review, the reviewer sees exactly what changed since.
// Pure functions — no I/O — so the shape is unit-tested in isolation.
// =============================================================================

const PROJECT_FIELDS = [
  "title",
  // Round 4 set 3: `type` is the key's legacyType, so it is compared only
  // when `typeKey` moved (see diffAgainstSnapshot).
  "type",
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
  // UX phase B3a: look and level criteria (unset reads null, as above).
  ...ROLE_CRITERIA_KEYS,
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

function isProjectType(value: Scalar | undefined): value is ProjectType {
  return (ProjectTypeValues as readonly (string | null | undefined)[]).includes(
    value,
  );
}

/**
 * The type key a snapshot approved. Snapshots store it since round 4 set 3;
 * an older one approved its `type`, whose key is what the migration's
 * backfill (and any later content import) gave the project:
 * LEGACY_PROJECT_TYPE_MAP[type].
 */
function approvedTypeKey(fields: Record<string, Scalar>): Scalar {
  if (fields.typeKey !== undefined) return fields.typeKey;
  return isProjectType(fields.type)
    ? LEGACY_PROJECT_TYPE_MAP[fields.type]
    : null;
}

/** Field-level changes between the last approval and the current row. */
export function diffAgainstSnapshot(
  snapshot: ApprovedSnapshot,
  project: ProjectWithRoles,
): ProjectReviewChange[] {
  const current = buildApprovedSnapshot(project, new Date(snapshot.approvedAt));
  const changes: ProjectReviewChange[] = [];

  const keyBefore = approvedTypeKey(snapshot.fields);
  const keyMoved = keyBefore !== (current.fields.typeKey ?? null);
  for (const field of PROJECT_FIELDS) {
    // Same key → same type, even if an admin changed the key's legacyType.
    if (field === "type" && !keyMoved) continue;
    const before =
      field === "typeKey" ? keyBefore : (snapshot.fields[field] ?? null);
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
