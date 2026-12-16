import { z } from "zod";

import {
  ProducerEntityTypeValues,
  ProjectStatusValues,
  VerificationStatusValues,
} from "../enums";

import { HiddenFilter, HiddenState } from "./admin-moderation";
import { ProducerAdminAccountFields } from "./producer";
import { ProjectView } from "./project";
import { ProducerVerificationSummary } from "./verification";

// =============================================================================
// Admin project review (GET /v1/admin/projects/:id). Mirror in
// ecc-admin/src/shared via `yarn sync:shared`.
//
// Everything under `signals` is ADVISORY — it arms the reviewer, it never
// decides. Payment-language detection in particular false-positives on
// legitimate rate discussions.
// =============================================================================
export const ScamSignalKindValues = [
  "PAYMENT_REQUEST",
  "CONTACT_DETAILS",
  "OFF_PLATFORM_MESSAGING",
] as const;
export type ScamSignalKind = (typeof ScamSignalKindValues)[number];

export const ScamSignal = z.object({
  kind: z.enum(ScamSignalKindValues),
  /** Where it was found, e.g. "description", "roles[1].description". */
  field: z.string(),
  /** Short window of text around the match, for the reviewer's eyes. */
  excerpt: z.string(),
});
export type ScamSignal = z.infer<typeof ScamSignal>;

// Round 4 set 3: + ProducerAdminAccountFields (group, type, contact person,
// about, links), so the reviewer sees them.
export const AdminProjectProducerView = z
  .object({
    id: z.string(),
    companyName: z.string(),
    companyType: z.string(),
    city: z.string(),
    governorate: z.string(),
    verified: z.boolean(),
    /** Latest identity verification on the account, if any was ever submitted. */
    verificationStatus: z.enum(VerificationStatusValues).nullable(),
    /** Round 4 set 2: company or individual. */
    entityType: z.enum(ProducerEntityTypeValues),
    /**
     * Round 4 set 2: the producer's business verification. A project that has
     * never been live can only be approved while `state` is APPROVED
     * (otherwise 409 PRODUCER_VERIFICATION_REQUIRED).
     */
    verificationSummary: ProducerVerificationSummary,
    fullName: z.string().nullable(),
    phone: z.string().nullable(),
    accountCreatedAt: z.string().datetime(),
    accountAgeDays: z.number().int().nonnegative(),
    projectCounts: z.object({
      total: z.number().int().nonnegative(),
      published: z.number().int().nonnegative(),
      rejected: z.number().int().nonnegative(),
      pendingReview: z.number().int().nonnegative(),
    }),
  })
  .merge(ProducerAdminAccountFields);
export type AdminProjectProducerView = z.infer<typeof AdminProjectProducerView>;

// QA 2026-11-02: a project that was approved before and came back to review
// (a live edit) is "edited"; `changes` lists what moved since that approval.
export const ProjectReviewChange = z.object({
  /** "title", "roles[Lead].payAmountEgp", "roles[Extra]" (added/removed). */
  field: z.string(),
  before: z.string().nullable(),
  after: z.string().nullable(),
});
export type ProjectReviewChange = z.infer<typeof ProjectReviewChange>;

export const AdminProjectReReview = z.object({
  edited: z.boolean(),
  lastApprovedAt: z.string().datetime().nullable(),
  changes: z.array(ProjectReviewChange),
});
export type AdminProjectReReview = z.infer<typeof AdminProjectReReview>;

export const AdminProjectModerator = z.object({
  userId: z.string(),
  email: z.string().nullable(),
});

export const AdminProjectReviewView = z.object({
  project: ProjectView,
  producer: AdminProjectProducerView,
  signals: z.object({
    flags: z.array(ScamSignal),
    producerIsNew: z.boolean(),
    producerUnverified: z.boolean(),
    producerHasRejections: z.boolean(),
  }),
  review: AdminProjectReReview,
  hidden: HiddenState,
  /** Who made the last decision, when there was one. */
  moderator: AdminProjectModerator.nullable(),
});
export type AdminProjectReviewView = z.infer<typeof AdminProjectReviewView>;

// GET /v1/admin/projects — the queue. Oldest first so nobody waits longest.
export const AdminProjectListQuery = z.object({
  status: z.enum(ProjectStatusValues).optional(),
  hidden: HiddenFilter,
});
export type AdminProjectListQuery = z.infer<typeof AdminProjectListQuery>;

export const AdminProjectListItem = ProjectView.extend({
  edited: z.boolean(),
}).merge(HiddenState);
export type AdminProjectListItem = z.infer<typeof AdminProjectListItem>;

/** Accounts younger than this are flagged as new to the reviewer. */
export const PRODUCER_NEW_ACCOUNT_DAYS = 7;
