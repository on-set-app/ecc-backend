// =============================================================================
// Comp-card chip taxonomies (ON-SET Phase 4) — the fixed FEARS / LOOK lists
// from the prototype's complete-profile hub. Stored as canonical Arabic
// values (same policy as shared/taxonomy/skills.ts); EN labels are display
// mappings, not storage values.
// =============================================================================

export const FEAR_CHIPS = ["مرتفعات", "ماء", "أماكن مغلقة"] as const;
export type FearChip = (typeof FEAR_CHIPS)[number];

export const LOOK_CHANGE_CHIPS = [
  "قص الشعر",
  "صبغ الشعر",
  "حلق الدقن",
  "زيادة/نقص وزن",
] as const;
export type LookChangeChip = (typeof LOOK_CHANGE_CHIPS)[number];

export const FEAR_CHIP_LABELS_EN: Readonly<Record<FearChip, string>> = {
  مرتفعات: "Heights",
  ماء: "Water",
  "أماكن مغلقة": "Enclosed spaces",
};

export const LOOK_CHANGE_CHIP_LABELS_EN: Readonly<
  Record<LookChangeChip, string>
> = {
  "قص الشعر": "Cut hair",
  "صبغ الشعر": "Dye hair",
  "حلق الدقن": "Shave beard",
  "زيادة/نقص وزن": "Gain/lose weight",
};
