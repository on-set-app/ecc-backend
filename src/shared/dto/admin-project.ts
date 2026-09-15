import { z } from 'zod';

import { VerificationStatusValues } from '../enums';

import { ProjectView } from './project';

// =============================================================================
// Admin project review (GET /v1/admin/projects/:id). Mirror in
// ecc-admin/src/shared via `yarn sync:shared`.
//
// Everything under `signals` is ADVISORY — it arms the reviewer, it never
// decides. Payment-language detection in particular false-positives on
// legitimate rate discussions.
// =============================================================================
export const ScamSignalKindValues = [
  'PAYMENT_REQUEST',
  'CONTACT_DETAILS',
  'OFF_PLATFORM_MESSAGING',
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

export const AdminProjectProducerView = z.object({
  id: z.string(),
  companyName: z.string(),
  companyType: z.string(),
  city: z.string(),
  governorate: z.string(),
  verified: z.boolean(),
  /** Latest identity verification on the account, if any was ever submitted. */
  verificationStatus: z.enum(VerificationStatusValues).nullable(),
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
});
export type AdminProjectProducerView = z.infer<typeof AdminProjectProducerView>;

export const AdminProjectReviewView = z.object({
  project: ProjectView,
  producer: AdminProjectProducerView,
  signals: z.object({
    flags: z.array(ScamSignal),
    producerIsNew: z.boolean(),
    producerUnverified: z.boolean(),
    producerHasRejections: z.boolean(),
  }),
});
export type AdminProjectReviewView = z.infer<typeof AdminProjectReviewView>;

/** Accounts younger than this are flagged as new to the reviewer. */
export const PRODUCER_NEW_ACCOUNT_DAYS = 7;
