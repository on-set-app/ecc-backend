import { normalizeSkillLabel, type LocalizedLabelInput } from "@shared";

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

export interface AccountTypeCandidate {
  /** The key a new type would get; absent on an edit (keys never change). */
  key?: string;
  label: LocalizedLabelInput;
}

/**
 * The type a candidate clashes with, or null. A clash is the candidate's key
 * against ANY stored key (archived types included — the key is permanent, so
 * an archived twin should be restored instead), or either label against
 * either label of a LIVE type, in any group. Labels compare folded
 * (normalizeSkillLabel). `excludeId` is the type being edited.
 */
export function findDuplicateAccountType(
  candidate: AccountTypeCandidate,
  rows: readonly AccountTypeLabelRow[],
  excludeId?: string,
): string | null {
  const wanted = [candidate.label.ar, candidate.label.en].map(
    normalizeSkillLabel,
  );
  for (const row of rows) {
    if (row.id === excludeId) continue;
    if (candidate.key !== undefined && row.key === candidate.key) return row.id;
    if (row.archivedAt !== null) continue;
    const taken = [row.labelAr, row.labelEn].map(normalizeSkillLabel);
    if (wanted.some((label) => taken.includes(label))) return row.id;
  }
  return null;
}
