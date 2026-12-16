import {
  normalizeSkillLabel,
  projectTypeKeyFromLabel,
  type LocalizedLabelInput,
  type ProjectType,
} from "@shared";

// =============================================================================
// Pure rules behind the admin project type writes (round 4 set 3).
// Group names, slugs and reorder sets follow the skills rules
// (skill-taxonomy.rules.ts), which the group service reuses as they are.
// =============================================================================

/** Key for a type whose English label has no latin letters or digits. */
export const PROJECT_TYPE_KEY_FALLBACK = "TYPE";
const KEY_SUFFIX_SEPARATOR = "_";

export interface ProjectTypeLabelRow {
  id: string;
  key: string;
  labelAr: string;
  labelEn: string;
  archivedAt: Date | null;
}

/**
 * The key a new type gets. A label-derived key is returned even when taken
 * (the caller reports the clash: an archived twin should be restored, not
 * shadowed); only the fallback is numbered (TYPE, TYPE_2, …).
 */
export function newProjectTypeKey(
  labelEn: string,
  taken: ReadonlySet<string>,
): string {
  const key = projectTypeKeyFromLabel(labelEn);
  if (key.length > 0) return key;
  if (!taken.has(PROJECT_TYPE_KEY_FALLBACK)) return PROJECT_TYPE_KEY_FALLBACK;
  for (let n = 2; ; n += 1) {
    const candidate = `${PROJECT_TYPE_KEY_FALLBACK}${KEY_SUFFIX_SEPARATOR}${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * The type a candidate clashes with, or null: its key (when given) against
 * ANY stored key, archived types included, or either label against the
 * labels of an ACTIVE type, folded with normalizeSkillLabel. `excludeId` is
 * the type being edited.
 */
export function findDuplicateType(
  label: LocalizedLabelInput,
  key: string | null,
  types: readonly ProjectTypeLabelRow[],
  excludeId?: string,
): string | null {
  const wanted = [label.ar, label.en].map(normalizeSkillLabel);
  for (const type of types) {
    if (type.id === excludeId) continue;
    if (key !== null && type.key === key) return type.id;
    if (type.archivedAt !== null) continue;
    const taken = [type.labelAr, type.labelEn].map(normalizeSkillLabel);
    if (wanted.some((value) => taken.includes(value))) return type.id;
  }
  return null;
}

/**
 * The old value LEGACY_PROJECT_TYPE_MAP sends to `key`, or null. Such a
 * type's legacyType is pinned to that value: otherwise a set-2 build would
 * no longer read back the type it wrote (contract §3.4 invariant).
 */
export function legacyValueOwnedBy(
  key: string,
  map: Readonly<Record<ProjectType, string>>,
): ProjectType | null {
  const owner = (Object.keys(map) as ProjectType[]).find(
    (legacy) => map[legacy] === key,
  );
  return owner ?? null;
}
