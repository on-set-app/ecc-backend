import { LEGACY_PROJECT_TYPE_MAP, type ProjectType } from "@shared";

// =============================================================================
// Round 4 set 3 (contract §3.3): which project type key a create or update
// asks to store. Pure — the service resolves the key against the live list.
// =============================================================================

export interface ProjectTypeChoiceInput {
  readonly typeKey?: string;
  readonly type?: ProjectType;
}

export interface PlannedProjectType {
  readonly key: string;
  /**
   * The client named the key, so it must exist and not be archived
   * (PROJECT_TYPE_INVALID otherwise). A legacy value's mapped key is stored
   * as is: a set-2 build has no other way to say what it means.
   */
  readonly checked: boolean;
}

/**
 * typeKey, else the legacy value's mapped key; null when neither. (The
 * schema lets a create send only one; typeKey is read first regardless.)
 */
export function plannedTypeOnCreate(
  input: ProjectTypeChoiceInput,
): PlannedProjectType | null {
  if (input.typeKey !== undefined) return { key: input.typeKey, checked: true };
  if (input.type !== undefined) {
    return { key: LEGACY_PROJECT_TYPE_MAP[input.type], checked: false };
  }
  return null;
}

/**
 * Null = leave the type alone. typeKey wins and is checked only when it
 * changes, so a project whose type was archived later stays editable. A
 * legacy `type` equal to the stored one (= the key's legacyType) never
 * overwrites a finer key; a different one sets its mapped key.
 */
export function plannedTypeOnUpdate(
  current: { readonly type: ProjectType; readonly typeKey: string },
  input: ProjectTypeChoiceInput,
): PlannedProjectType | null {
  if (input.typeKey !== undefined) {
    return input.typeKey === current.typeKey
      ? null
      : { key: input.typeKey, checked: true };
  }
  if (input.type === undefined || input.type === current.type) return null;
  const key = LEGACY_PROJECT_TYPE_MAP[input.type];
  return key === current.typeKey ? null : { key, checked: false };
}
