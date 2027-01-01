import { z } from "zod";

import {
  ApplicationStatusValues,
  BookingStatusValues,
  GenderIdentityValues,
  ShootModeValues,
} from "../enums";
import { actionConsentsInput } from "./consent";
import { MediaAssetView } from "./media";

// =============================================================================
// Application — Sprint 4 marketplace loop.
// -----------------------------------------------------------------------------
// Talent applies to a published role with an optional cover note + a
// curated subset of their media (headshot, reel, photos). Producer
// reviews via folders (To Review / Shortlist / No). The state machine
// is enforced server-side by ApplicationService; clients only POST verb
// transitions, never raw status writes.
// =============================================================================

export const CreateApplicationInput = z.object({
  // Optional pitch (≤ 500). Trimmed on the wire so accidental leading
  // whitespace doesn't make the badge "(unread)" pulse for an empty note.
  note: z.string().trim().max(500).optional(),
  // Talent picks 0..N of their existing media assets to attach. Server
  // verifies ownership (talent must own each id). Cap at 6 to keep the
  // application card scannable.
  selectedMediaIds: z.array(z.string().min(1)).max(6).default([]),
  // UX phase B5: the apply screen's ticks, stored with the application.
  consents: actionConsentsInput("APPLY").optional(),
});
export type CreateApplicationInput = z.infer<typeof CreateApplicationInput>;

// Producer-side query for `GET /v1/projects/:id/applications`. Folder is a
// stable mnemonic that maps to one or more underlying ApplicationStatus
// values; see ApplicationService.listForProducer for the mapping.
export const ApplicantSortValues = ["TRUST", "NEWEST"] as const;
export type ApplicantSort = (typeof ApplicantSortValues)[number];

export const ListProjectApplicationsQuery = z.object({
  folder: z.enum(["to_review", "shortlist", "booked", "no"]).optional(),
  // ON-SET Phase 9 — narrow to one role. The dashboard's per-role rows
  // ("3 new") land here, and a row that opened the whole project's
  // applicants would make its own numbers unfindable.
  roleId: z.string().trim().min(1).optional(),
  // ON-SET Phase 6 — anti-pay-to-win ordering.
  //
  // TRUST (the default) ranks by identity verification, then skill overlap,
  // then oldest-first so a patient applicant is rewarded rather than buried.
  // NEWEST preserves the pre-Phase-6 recency order for producers
  // mid-casting who rely on it.
  //
  // Defaulting to TRUST is the product decision: the fair order is what a
  // producer sees unless they deliberately choose otherwise.
  sort: z.enum(ApplicantSortValues).default("TRUST"),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type ListProjectApplicationsQuery = z.infer<
  typeof ListProjectApplicationsQuery
>;

// =============================================================================
// Read views
// =============================================================================

/**
 * Compact talent preview for the producer's application list — just enough
 * to make a triage decision without round-tripping for the full profile.
 */
export const ApplicationTalentPreview = z.object({
  id: z.string(),
  displayName: z.string(),
  primaryPhotoUrl: z.string().url().nullable(),
  city: z.string(),
  governorate: z.string(),
  ageYears: z.number().int().nullable(),
  // UX phase B3a: MALE, FEMALE or OTHER (NON_BINARY and PREFER_NOT_TO_SAY
  // read OTHER); the new list is genderIdentity, optional for clients that
  // parse an older server.
  gender: z.string().nullable(),
  genderIdentity: z.enum(GenderIdentityValues).optional(),
  // Categories + 0..3 highlight skills — full skill list lives on the
  // talent detail screen, not in the row.
  categories: z.array(z.string()),
  highlightSkills: z.array(z.string()),
  isMinor: z.boolean(),
  verifiedAt: z.string().datetime().nullable(),
  // UX phase B7: present (true) only on a guardian-managed child's profile.
  guardianManaged: z.literal(true).optional(),
  // Update 5: present (true) when the talent deleted their account. Within
  // the 30-day window the name and photo still show; once the account is
  // erased, the only applications left are the withdrawals the producer was
  // told about, and they come with displayName "", no photo, no details and
  // no skill match: show them as a deleted account.
  accountDeleted: z.literal(true).optional(),
});
export type ApplicationTalentPreview = z.infer<typeof ApplicationTalentPreview>;

/** Compact role preview — used on the talent's "my applications" view. */
export const ApplicationRolePreview = z.object({
  id: z.string(),
  title: z.string(),
  projectId: z.string(),
  projectTitle: z.string(),
  category: z.string(),
  // ON-SET Phase 8: the shoot dates of the role applied to. Free to carry —
  // the mapper already holds the project row — and the alternative was one
  // project read per application to show them. Null on the projects
  // published before dates were required at submit.
  shootStart: z.string().datetime().nullable(),
  shootEnd: z.string().datetime().nullable(),
  // Production round 1 — DAYS: the shoot is exactly shootDays (YYYY-MM-DD);
  // RANGE: every day in shootStart..shootEnd, shootDays [].
  shootMode: z.enum(ShootModeValues),
  shootDays: z.array(z.string()),
  applyDeadline: z.string().datetime().nullable(),
});
export type ApplicationRolePreview = z.infer<typeof ApplicationRolePreview>;

/**
 * How much of the role's brief this applicant lists (ON-SET Phase 9).
 *
 * Hits alone are unreadable — "2" means nothing without knowing whether the
 * role asked for two skills or nine — so the totals travel with them and the
 * row can render "2 of 5".
 *
 * Producer-side only. The counts derive from SELF-REPORTED skills, so to the
 * talent they would read as a score of their chances while saying nothing
 * they don't already know; and since neither list blocks an application,
 * there is no gate for them to understand. If a later phase gives talent a
 * "why am I ranked here" surface, it should explain the whole trust order,
 * not leak one term of it.
 */
export const ApplicationSkillMatch = z.object({
  requiredHits: z.number().int().nonnegative(),
  requiredTotal: z.number().int().nonnegative(),
  preferredHits: z.number().int().nonnegative(),
  preferredTotal: z.number().int().nonnegative(),
});
export type ApplicationSkillMatch = z.infer<typeof ApplicationSkillMatch>;

export const ApplicationView = z.object({
  id: z.string(),
  roleId: z.string(),
  talentId: z.string(),
  status: z.enum(ApplicationStatusValues),
  note: z.string().nullable(),
  selectedMediaIds: z.array(z.string()),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  // Optional embeds — included in producer's list view (talent preview)
  // and talent's list view (role preview). Both null on the bare write
  // response (POST /apply returns just the application).
  talent: ApplicationTalentPreview.nullable(),
  role: ApplicationRolePreview.nullable(),
  // Sprint 5: when a booking exists for this application, expose the
  // most-recent non-terminal booking id so the producer/talent UI can deep-
  // link to it without a separate fetch. Null when no booking has been
  // issued or when the only booking is DECLINED (terminal, decoupled).
  // Lifecycle: ISSUED → ACCEPTED → COMPLETED preserves activeBookingId
  // through to the COMPLETED state so the producer can still tap "Open
  // booking" to view the contract paper trail. CANCELLED also stays
  // visible until a new booking is issued.
  activeBookingId: z.string().nullable(),
  // The status of that same booking, null exactly when activeBookingId is
  // null. A CANCELLED or COMPLETED booking still sets activeBookingId (see
  // above), so this is how a client tells a live offer (ISSUED) or booking
  // (ACCEPTED) from one that is over. Who cancelled is not said here: the
  // talent's booking read carries the reason, the producer's never does.
  activeBookingStatus: z.enum(BookingStatusValues).nullable(),
  /**
   * @deprecated Self-tape removed (simplification); always false; field
   * removed next release. Builds already on phones still read it.
   */
  hasTape: z.literal(false),
  // ON-SET Phase 9 — null on the talent's own view and on the bare write
  // response; see ApplicationSkillMatch for why.
  skillMatch: ApplicationSkillMatch.nullable(),
  // QA 2026-11-02 — the media the talent attached (selectedMediaIds,
  // resolved). Filled ONLY on the owning producer's detail read
  // (GET /v1/applications/:id); null on every list and on the talent's own
  // views. Order follows selectedMediaIds; ids the talent has since deleted
  // are dropped. URLs are the same public media URLs the talent's profile
  // serves, so no signing or expiry applies.
  selectedMedia: z.array(MediaAssetView).nullable(),
  // When the producer first looked at this application (the applicant list
  // or the applicant detail). Null = not yet. Shown to the talent as "Seen".
  producerSeenAt: z.string().datetime().nullable(),
  // The conversation opened when the producer shortlisted; null until then.
  // Lets the talent's application screen link straight to the chat.
  threadId: z.string().nullable(),
  // ON-SET 2 (R-16): how many private notes the calling producer keeps on
  // this applicant. Present ONLY on the owning producer's list and detail
  // reads; the key is absent (not null) from every talent-facing view and
  // from write responses, so a talent payload never even names it.
  // UX phase B6: the project team's notes (every author), on the reads of
  // the owner and of every team member; a note written before teams existed
  // counts for its author only.
  noteCount: z.number().int().nonnegative().optional(),
});
export type ApplicationView = z.infer<typeof ApplicationView>;

export const ApplicationListResult = z.object({
  items: z.array(ApplicationView),
  nextCursor: z.string().nullable(),
});
export type ApplicationListResult = z.infer<typeof ApplicationListResult>;

// =============================================================================
// Bulk "Not this time" (ON-SET 2, R-17)
// -----------------------------------------------------------------------------
// `POST /v1/applications/reject` — the producer's Select-mode toolbar. Every
// id must belong to a role the producer owns or the whole request fails and
// nothing changes. Ids already out of the running (REJECTED, WITHDRAWN,
// BOOKED) are skipped, not errors, so a retry after a flaky network is safe.
// =============================================================================

/** Most applications one bulk request may touch (after de-duplication). */
export const MAX_BULK_REJECT = 50;

export const BulkRejectApplicationsInput = z.object({
  applicationIds: z.array(z.string().trim().min(1)).min(1).max(MAX_BULK_REJECT),
});
export type BulkRejectApplicationsInput = z.infer<
  typeof BulkRejectApplicationsInput
>;

export const BULK_REJECT_OUTCOMES = {
  REJECTED: "REJECTED",
  SKIPPED: "SKIPPED",
} as const satisfies Record<string, string>;
export type BulkRejectOutcome =
  (typeof BULK_REJECT_OUTCOMES)[keyof typeof BULK_REJECT_OUTCOMES];

export const BulkRejectItemResult = z.object({
  applicationId: z.string(),
  outcome: z.enum([
    BULK_REJECT_OUTCOMES.REJECTED,
    BULK_REJECT_OUTCOMES.SKIPPED,
  ]),
  // The status after the request: REJECTED for a rejected row, the
  // unchanged (final) status for a skipped one.
  status: z.enum(ApplicationStatusValues),
});
export type BulkRejectItemResult = z.infer<typeof BulkRejectItemResult>;

export const BulkRejectApplicationsResult = z.object({
  // One entry per distinct requested id, in request order.
  results: z.array(BulkRejectItemResult),
});
export type BulkRejectApplicationsResult = z.infer<
  typeof BulkRejectApplicationsResult
>;
