// =============================================================================
// Account lifecycle constants (QA 2026-11-02).
// -----------------------------------------------------------------------------
// Deleting an account locks it and winds down what it was part of. An
// ACCEPTED booking is the one thing the cascade will not cancel on its own:
// the other side cleared that day, so it is flagged for an admin instead.
// =============================================================================

export const BookingAttentionReasons = {
  /** The talent or the producer on the booking deleted their account. */
  AccountDeleted: "ACCOUNT_DELETED",
  /**
   * The booking is on a role for under-18s, or with a talent under 18, and
   * was confirmed before ON-SET dropped minor roles (decision 2026-11-02).
   * Written by scripts/close-minor-roles.ts.
   */
  MinorRole: "MINOR_ROLE",
} as const satisfies Record<string, string>;

export type BookingAttentionReason =
  (typeof BookingAttentionReasons)[keyof typeof BookingAttentionReasons];
