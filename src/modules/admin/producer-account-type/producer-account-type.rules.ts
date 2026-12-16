import {
  normalizeSkillLabel,
  PRODUCER_ACCOUNT_TYPE_KEY_MAX_LENGTH,
  type LocalizedLabelInput,
  type UpdateProducerAccountTypeInput,
} from "@shared";

// =============================================================================
// Pure rules behind the producer account type admin (round 4 set 3).
// =============================================================================

export interface AccountTypeLabelRow {
  id: string;
  key: string;
  labelAr: string;
  labelEn: string;
  archivedAt: Date | null;
}

const KEY_SUFFIX_SEPARATOR = "_";
/** The first number a clashing key gets (X, then X_2, X_3, …). */
const FIRST_KEY_SUFFIX = 2;

/**
 * The live type whose label (either language) equals one of `label`'s, or
 * null. Labels compare folded (normalizeSkillLabel), across languages, and
 * only against LIVE types: an archived type's names are free to reuse.
 * `excludeId` is the type being edited.
 */
export function findLabelClash(
  label: LocalizedLabelInput,
  rows: readonly AccountTypeLabelRow[],
  excludeId?: string,
): string | null {
  const wanted = [label.ar, label.en].map(normalizeSkillLabel);
  for (const row of rows) {
    if (row.id === excludeId || row.archivedAt !== null) continue;
    const taken = [row.labelAr, row.labelEn].map(normalizeSkillLabel);
    if (wanted.some((value) => taken.includes(value))) return row.id;
  }
  return null;
}

export type NewAccountTypeKey =
  | { readonly key: string }
  | { readonly existingTypeId: string };

/**
 * The key a new type gets from its label-derived `base` (the caller has
 * already refused a label a live type uses). Keys are permanent, so every
 * stored key counts, archived types included:
 * - no type holds `base` → `base`;
 * - an ARCHIVED type holds it → that type, for a 409: the admin restores it
 *   rather than shadowing it;
 * - a LIVE type holds it (a different label that folds to the same key,
 *   "Post-production" / "Post production") → `base_2`, `base_3`, … — the
 *   first no type holds, cut to fit the key length limit.
 */
export function newAccountTypeKey(
  base: string,
  rows: readonly AccountTypeLabelRow[],
): NewAccountTypeKey {
  const holder = rows.find((row) => row.key === base);
  if (!holder) return { key: base };
  if (holder.archivedAt !== null) return { existingTypeId: holder.id };
  const taken = new Set(rows.map((row) => row.key));
  for (let n = FIRST_KEY_SUFFIX; ; n += 1) {
    const suffix = `${KEY_SUFFIX_SEPARATOR}${n}`;
    const stem = base
      .slice(0, PRODUCER_ACCOUNT_TYPE_KEY_MAX_LENGTH - suffix.length)
      .replace(/_+$/, "");
    const candidate = `${stem}${suffix}`;
    if (!taken.has(candidate)) return { key: candidate };
  }
}

/**
 * Whether a PATCH would change the stored type. One that would not writes
 * nothing: no revision bump (clients keep their cached list) and no audit
 * row. Labels compare exactly — a case or spacing fix is a change.
 */
export function changesAccountType(
  current: Pick<AccountTypeLabelRow, "labelAr" | "labelEn" | "archivedAt">,
  input: UpdateProducerAccountTypeInput,
): boolean {
  const relabels =
    input.label !== undefined &&
    (input.label.ar !== current.labelAr || input.label.en !== current.labelEn);
  const archiving =
    input.archived !== undefined &&
    input.archived !== (current.archivedAt !== null);
  return relabels || archiving;
}

/** Same ids in the same positions: a reorder that moves nothing. */
export function isSameOrder(
  ids: readonly string[],
  current: readonly string[],
): boolean {
  return (
    ids.length === current.length && ids.every((id, i) => id === current[i])
  );
}
