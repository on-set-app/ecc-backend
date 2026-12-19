import type { SavedTalentRow } from "@shared";

import { toTalentSearchRow } from "../talent.mapper";

import type { SavedTalentListRow } from "./saved-talent.repository";

/** The talent search row, plus when this producer saved the talent. */
export function toSavedTalentRow(row: SavedTalentListRow): SavedTalentRow {
  return {
    ...toTalentSearchRow(row.talent),
    savedAt: row.createdAt.toISOString(),
  };
}
