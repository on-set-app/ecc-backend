import {
  normalizeSkillLabel,
  skillLevelsAccepted,
  type LocalizedLabelInput,
  type SkillLevelScale,
} from "@shared";

// =============================================================================
// Pure rules behind the admin taxonomy writes (round 3, decision 4).
// =============================================================================

export const SKILL_GROUP_SLUG_MAX_LENGTH = 40;
/** Slug for a group whose English name has no ascii letters or digits. */
export const SKILL_GROUP_SLUG_FALLBACK = "group";

export interface SkillLabelRow {
  id: string;
  value: string;
  labelAr: string;
  labelEn: string;
  archivedAt: Date | null;
}

export interface GroupNameRow {
  id: string;
  nameAr: string;
  nameEn: string;
}

/**
 * The skill a candidate label clashes with, or null. A clash is the Arabic
 * label against ANY stored value (archived skills included — the value is
 * the permanent key, and an archived twin should be restored instead), or
 * either label against the labels of an ACTIVE skill. Compared with
 * normalizeSkillLabel. `excludeId` is the skill being edited.
 */
export function findDuplicateSkill(
  label: LocalizedLabelInput,
  skills: readonly SkillLabelRow[],
  excludeId?: string,
): string | null {
  const ar = normalizeSkillLabel(label.ar);
  const en = normalizeSkillLabel(label.en);
  for (const skill of skills) {
    if (skill.id === excludeId) continue;
    if (normalizeSkillLabel(skill.value) === ar) return skill.id;
    if (skill.archivedAt !== null) continue;
    const taken = [skill.labelAr, skill.labelEn].map(normalizeSkillLabel);
    if (taken.includes(ar) || taken.includes(en)) return skill.id;
  }
  return null;
}

/** The group (archived ones included) whose name clashes, or null. */
export function findDuplicateGroup(
  name: LocalizedLabelInput,
  groups: readonly GroupNameRow[],
  excludeId?: string,
): string | null {
  const wanted = [name.ar, name.en].map(normalizeSkillLabel);
  for (const group of groups) {
    if (group.id === excludeId) continue;
    const taken = [group.nameAr, group.nameEn].map(normalizeSkillLabel);
    if (wanted.some((label) => taken.includes(label))) return group.id;
  }
  return null;
}

/** Lower-case ascii kebab key from an English name ("Arts & Crafts" → "arts-crafts"). */
export function slugFromName(nameEn: string): string {
  const slug = nameEn
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, SKILL_GROUP_SLUG_MAX_LENGTH)
    .replace(/^-+|-+$/g, "");
  return slug.length > 0 ? slug : SKILL_GROUP_SLUG_FALLBACK;
}

/** `base`, or `base-2`, `base-3`, … — the first one not taken. */
export function uniqueSlug(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const candidate = `${base}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** A reorder list must name exactly the current children, each once. */
export function isSameChildSet(
  ids: readonly string[],
  current: readonly string[],
): boolean {
  if (ids.length !== current.length) return false;
  const known = new Set(current);
  return ids.every((id) => known.has(id)) && new Set(ids).size === ids.length;
}

/**
 * The stored (Arabic) level values a scale allows; none without a scale.
 * UX phase B3a: its legacy levels too, so a scale change keeps them.
 */
export function allowedLevels(scale: SkillLevelScale | null): string[] {
  return scale ? skillLevelsAccepted(scale) : [];
}
