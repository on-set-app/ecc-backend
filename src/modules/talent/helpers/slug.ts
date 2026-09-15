// =============================================================================
// Share-slug base (ON-SET Phase 4). Must mirror the SQL backfill in
// migration 20260805190000_onset_p4_compcard byte-for-byte:
//   lower(NFC displayName) → whitespace runs to '-' → keep [a-z0-9,
//   Arabic U+0600–U+06FF, '-'] only → collapse '-' runs → trim '-' →
//   fallback 'talent' when < 2 chars survive.
// The service appends `-{last 6 of profile cuid}` to make the final slug
// deterministic and collision-proof.
// =============================================================================

const SLUG_FALLBACK = "talent";
const SLUG_MIN_BASE_LENGTH = 2;

export function slugBaseFromDisplayName(displayName: string): string {
  const base = displayName
    .normalize("NFC")
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9؀-ۿ-]/g, "")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "");
  return base.length < SLUG_MIN_BASE_LENGTH ? SLUG_FALLBACK : base;
}
