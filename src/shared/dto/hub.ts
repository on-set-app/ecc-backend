import { z } from "zod";

import { ShootModeValues } from "../enums";

import { ConflictInfo } from "./conflict";

// =============================================================================
// Hub ("My work") — ON-SET Phase 8.
// -----------------------------------------------------------------------------
// `GET /v1/talents/me/hub` is the first request a talent makes on opening the
// app, and it replaces their home screen. It is one aggregate rather than
// five reads because a home screen that paints in five stages reads as a
// broken app, not a fast one.
//
// Everything here is a SUMMARY. Each card and counter deep-links to the
// surface that owns the full list; none of them paginate. When something is
// missing the field is null and the client renders a designed empty state —
// a new talent sees this screen before they see anything else, so "no data"
// is a first-run experience, not an error path.
// =============================================================================

/**
 * The next confirmed shoot: an ACCEPTED booking whose project has a
 * `shootStart` in the future, nearest first.
 *
 * `addressLine` is present here for the same reason it exists at all — the
 * talent holds an accepted booking on this project. See ProjectView's note on
 * the reveal rule. It stays null until the producer fills it in.
 */
export const HubNextShoot = z.object({
  bookingId: z.string(),
  roleId: z.string(),
  roleTitle: z.string(),
  projectId: z.string(),
  projectTitle: z.string(),
  producerName: z.string(),
  city: z.string(),
  governorate: z.string(),
  addressLine: z.string().nullable(),
  // Production round 1 — the map pin, revealed on exactly the same grounds.
  lat: z.number().nullable(),
  lng: z.number().nullable(),
  shootStart: z.string().datetime(),
  shootEnd: z.string().datetime().nullable(),
  // Production round 1 — DAYS: the shoot is exactly shootDays (YYYY-MM-DD);
  // RANGE: every day in shootStart..shootEnd, shootDays [].
  shootMode: z.enum(ShootModeValues),
  shootDays: z.array(z.string()),
});
export type HubNextShoot = z.infer<typeof HubNextShoot>;

/**
 * The saved call closing soonest. Drawn from SavedRole (Phase 7), so it is
 * only ever a role the talent explicitly bookmarked — never a suggestion.
 */
export const HubNextDeadline = z.object({
  roleId: z.string(),
  roleTitle: z.string(),
  projectTitle: z.string(),
  applyDeadline: z.string().datetime(),
});
export type HubNextDeadline = z.infer<typeof HubNextDeadline>;

/** A pending invitation card. */
export const HubInvitation = z.object({
  id: z.string(),
  roleId: z.string(),
  roleTitle: z.string(),
  projectId: z.string(),
  projectTitle: z.string(),
  producerName: z.string(),
  createdAt: z.string().datetime(),
  /**
   * @deprecated Calendar removed in round 4 set 2; always no-conflict; field
   * removed next release. Always NO_CONFLICT (`{status: "NONE", items: []}`):
   * the round-4 TestFlight app requires the field — see dto/conflict.ts.
   */
  conflict: ConflictInfo,
});
export type HubInvitation = z.infer<typeof HubInvitation>;

/**
 * The counter tiles. Each is a live count of a surface the talent can open,
 * and each tile deep-links into that surface pre-filtered — a number with
 * nowhere to go is decoration.
 *
 * `completedThisMonth` is calendar-month-to-date in the server's clock, not a
 * rolling 30 days: it is a "how am I doing this month" signal, and a rolling
 * window would silently drop a job the user still counts.
 */
export const HubCounters = z.object({
  /**
   * Every pending invitation `invitations` draws from (same filter), not
   * capped: `invitations` holds at most HUB_INVITATION_LIMIT of them, so
   * "N invitations to apply" reads this, not the list's length.
   */
  pendingInvitations: z.number().int().nonnegative(),
  pendingApplications: z.number().int().nonnegative(),
  savedDrafts: z.number().int().nonnegative(),
  /**
   * @deprecated Self-tape removed (simplification); always 0; field removed
   * next release. Builds already on phones still read it.
   */
  tapesRequested: z.literal(0),
  completedThisMonth: z.number().int().nonnegative(),
});
export type HubCounters = z.infer<typeof HubCounters>;

export const HubView = z.object({
  nextShoot: HubNextShoot.nullable(),
  nextDeadline: HubNextDeadline.nullable(),
  invitations: z.array(HubInvitation),
  counters: HubCounters,
});
export type HubView = z.infer<typeof HubView>;
