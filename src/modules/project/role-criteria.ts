import type { Role } from "@prisma/client";

import type { RoleView } from "@shared";

// =============================================================================
// UX phase B3a — a role's look and level criteria (docs/ux-phase/B3a-value-lists.md).
// Each is optional, NULL = any. The DTOs check the values (an enum value, or
// a current rung of the criterion's scale); this file only moves them
// between the request, the row and the view, key by key.
// =============================================================================

export const ROLE_CRITERIA_KEYS = [
  "eyeColor",
  "hairColor",
  "build",
  "clothingSize",
  "languageLevel",
  "experienceLevel",
  "professionalLevel",
  "licenceLevel",
  "stuntLevel",
  "accentLevel",
] as const satisfies readonly (keyof Role & keyof RoleView)[];
export type RoleCriteriaKey = (typeof ROLE_CRITERIA_KEYS)[number];

export type RoleCriteria = Pick<Role, RoleCriteriaKey>;

/** A role write's criteria; absent leaves the stored value, null clears it. */
export type RoleCriteriaInput = { [K in RoleCriteriaKey]?: Role[K] | null };

/** The columns a write sets: the keys the body carried, absent ones left out. */
export function roleCriteriaColumns(
  input: RoleCriteriaInput,
): Partial<RoleCriteria> {
  const out: Partial<Record<RoleCriteriaKey, unknown>> = {};
  for (const key of ROLE_CRITERIA_KEYS) {
    if (input[key] !== undefined) out[key] = input[key];
  }
  return out as Partial<RoleCriteria>;
}

/** Every criterion as a view key (null = any). */
export function roleCriteriaView(role: RoleCriteria): RoleCriteria {
  const out: Partial<Record<RoleCriteriaKey, unknown>> = {};
  for (const key of ROLE_CRITERIA_KEYS) out[key] = role[key] ?? null;
  return out as RoleCriteria;
}

/** Does the patch change any criterion of the stored role? */
export function roleCriteriaChanged(
  role: RoleCriteria,
  input: RoleCriteriaInput,
): boolean {
  return ROLE_CRITERIA_KEYS.some(
    (key) => input[key] !== undefined && input[key] !== role[key],
  );
}
