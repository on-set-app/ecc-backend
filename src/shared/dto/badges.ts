import { z } from "zod";

// =============================================================================
// Update 5: the numbers on the app's tabs, in one light call.
//
//   GET  /v1/me/badges        → TabBadges
//   POST /v1/me/badges/seen   → TabBadges (fresh, after the mark)
//
// A field is null when the tab does not exist for the caller's side (talent
// or producer); Profile never has a number, so it has no field. Numbers are
// exact; the app shows 99+.
//
// When each number goes down:
//   messages  a chat stops counting when it is opened (POST
//             /v1/threads/:id/read) or on mark all read. The Messages tab's
//             own rule: the inbox's `unread=true` list, counted.
//   roles     the invitations the Today screen's "N invitations to apply"
//             counts (still waiting for the talent's answer, role not closed,
//             project not deleted), created after the talent last opened the
//             invitations list (seen, tab "roles"). Answering one (applying
//             or declining), the role closing, or a block takes it off.
//   today     offers (ISSUED bookings) waiting for the talent's answer. Goes
//             down only on accept, decline, the producer cancelling, or a
//             block; there is nothing to mark seen. An offer has no expiry:
//             its reply-by day is informational and the offer can still be
//             accepted after it, so it keeps counting.
//   projects  the project cards' "N new": SUBMITTED applications nobody on
//             the project has opened yet (Application.producerSeenAt), on the
//             projects the producer owns or is on the team of while they are
//             published. Opening a role's applicants clears them for the
//             whole team: seen with tab "projects" and a roleId does exactly
//             what POST /v1/projects/:id/applications/seen does for that role
//             (the app already calls it when a role's board opens). Seen
//             with tab "projects" and no roleId clears the caller's own
//             number only: applications that arrived before it stop
//             counting for them, and nobody's "N new" or the talent's "Seen"
//             changes. Shortlisting, rejecting or the talent withdrawing
//             also takes one off.
// =============================================================================

export const TabBadges = z.object({
  messages: z.number().int().min(0),
  /** Talent only; null for producers. */
  roles: z.number().int().min(0).nullable(),
  /** Talent only; null for producers. */
  today: z.number().int().min(0).nullable(),
  /** Producer only; null for talent. */
  projects: z.number().int().min(0).nullable(),
});
export type TabBadges = z.infer<typeof TabBadges>;

export const TabBadgeSeenTabValues = ["roles", "projects"] as const;
export type TabBadgeSeenTab = (typeof TabBadgeSeenTabValues)[number];

export const MarkTabBadgeSeenInput = z.discriminatedUnion("tab", [
  // The talent opened the invitations list.
  z.object({ tab: z.literal("roles") }),
  // The producer opened one role's applicants (roleId), or cleared the
  // Projects tab as a whole (no roleId). A roleId the caller may not open
  // answers 404, like any project read.
  z.object({
    tab: z.literal("projects"),
    roleId: z.string().trim().min(1).optional(),
  }),
]);
export type MarkTabBadgeSeenInput = z.infer<typeof MarkTabBadgeSeenInput>;
