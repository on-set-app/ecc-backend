import {
  normalizeSkillLabel,
  PROJECT_TYPE_KEY_MAX_LENGTH,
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
 * The key a new type gets: its English label in UPPER_SNAKE, else the
 * fallback. Keys are permanent and nobody has to read them, so a key a live
 * type already holds (another label, e.g. "Web" next to Web series = WEB)
 * gets the first free suffix: WEB_2, WEB_3, …. A label whose key an ARCHIVED
 * type holds names that type instead: the admin restores it rather than
 * shadowing it. (Same-label duplicates are caught earlier, by label.)
 */
export type NewProjectTypeKey =
  | { readonly key: string }
  | { readonly archivedTypeId: string };

export function newProjectTypeKey(
  labelEn: string,
  types: readonly Pick<ProjectTypeLabelRow, "id" | "key" | "archivedAt">[],
): NewProjectTypeKey {
  const byKey = new Map(types.map((type) => [type.key, type]));
  const derived = projectTypeKeyFromLabel(labelEn);
  const base = derived || PROJECT_TYPE_KEY_FALLBACK;
  const holder = byKey.get(base);
  if (!holder) return { key: base };
  if (derived && holder.archivedAt !== null) {
    return { archivedTypeId: holder.id };
  }
  for (let n = 2; ; n += 1) {
    const candidate = suffixedKey(base, n);
    if (!byKey.has(candidate)) return { key: candidate };
  }
}

/** `base_n`, the base cut so the whole key stays within the maximum. */
function suffixedKey(base: string, n: number): string {
  const suffix = `${KEY_SUFFIX_SEPARATOR}${n}`;
  const room = PROJECT_TYPE_KEY_MAX_LENGTH - suffix.length;
  return `${base.slice(0, room).replace(/_+$/, "")}${suffix}`;
}

/**
 * The active type whose label clashes with `label`, or null: either label
 * against either label of an ACTIVE type, folded with normalizeSkillLabel.
 * `excludeId` is the type being edited. (Keys: see newProjectTypeKey.)
 */
export function findDuplicateType(
  label: LocalizedLabelInput,
  types: readonly ProjectTypeLabelRow[],
  excludeId?: string,
): string | null {
  const wanted = [label.ar, label.en].map(normalizeSkillLabel);
  for (const type of types) {
    if (type.id === excludeId || type.archivedAt !== null) continue;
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
