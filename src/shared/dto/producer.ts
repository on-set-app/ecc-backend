import { z } from "zod";

import { ProducerEntityTypeValues } from "../enums";
import { EgyptGovernorates } from "../taxonomy/egypt";
import { MEDIA_ALLOWED_IMAGE_TYPES, MEDIA_MAX_IMAGE_BYTES } from "./media";
import { SafeDisplayNameField } from "./name";

// Round 4 set 2: these four ARE the producer account groups (labels and
// picker order: PRODUCER_ACCOUNT_GROUPS in taxonomy/producer-account-groups).
// The wire values stay as they were so older builds keep working.
export const ProducerCompanyTypeValues = [
  "studio",
  "agency",
  "freelance",
  "brand",
] as const;
export type ProducerCompanyType = (typeof ProducerCompanyTypeValues)[number];
export const ProducerCompanyTypes = {
  STUDIO: "studio",
  AGENCY: "agency",
  FREELANCE: "freelance",
  BRAND: "brand",
} as const satisfies Record<string, ProducerCompanyType>;

/**
 * ON-SET Phase 9 — company logo. Same key discipline as the project cover:
 * the presign mints `producer/{producerId}/logo/{ulid}.{ext}`, the client
 * hands the KEY back, and the server is the only thing that turns a key
 * into a stored URL.
 */
export const PRODUCER_LOGO_KEY_SEGMENT = "logo";

export const CreateProducerLogoUrlInput = z.object({
  contentType: z.enum(MEDIA_ALLOWED_IMAGE_TYPES),
  sizeBytes: z.number().int().positive().max(MEDIA_MAX_IMAGE_BYTES),
});
export type CreateProducerLogoUrlInput = z.infer<
  typeof CreateProducerLogoUrlInput
>;

/** No publicUrl, and must never gain one — see ProjectCoverUrlView. */
export const ProducerLogoUrlView = z.object({
  key: z.string(),
  uploadUrl: z.string().url(),
  headers: z.record(z.string()),
  expiresAt: z.string().datetime(),
});
export type ProducerLogoUrlView = z.infer<typeof ProducerLogoUrlView>;

/** Cinema in Egypt predates this by a while, but a company does not. */
export const PRODUCER_FOUNDED_YEAR_MIN = 1900;

/**
 * Bounded at parse time, not at module load: a `.max(2026)` frozen when the
 * process booted starts rejecting the current year on the first of January.
 */
const FoundedYear = z
  .number()
  .int()
  .min(PRODUCER_FOUNDED_YEAR_MIN)
  .refine((year) => year <= new Date().getUTCFullYear(), {
    message: "foundedYear cannot be in the future",
  });

export const CreateProducerProfileInput = z.object({
  // QA 2026-11-02: bidi controls stripped, markup refused.
  companyName: SafeDisplayNameField(2, 120),
  companyType: z.enum(ProducerCompanyTypeValues),
  city: z.string().trim().min(1),
  // Q2.9: taxonomy key, localised client-side.
  governorate: z.enum(EgyptGovernorates),
  website: z.string().url().optional(),
  foundedYear: FoundedYear.optional(),
  /**
   * Round 4 set 2 — company or individual; decides which documents the
   * verification needs. It follows the account group (owner Q2): studio,
   * brand and agency → COMPANY, freelance → INDIVIDUAL. Optional: omitted,
   * it is derived from companyType (on create, and whenever an update sends
   * companyType). Sent, it must match companyType — the one sent, or the
   * stored one — or the call is 400 VALIDATION_FAILED.
   */
  entityType: z.enum(ProducerEntityTypeValues).optional(),
});
export type CreateProducerProfileInput = z.infer<
  typeof CreateProducerProfileInput
>;

export const UpdateProducerProfileInput =
  CreateProducerProfileInput.partial().extend({
    // Null clears each of these. `logoKey` is the key from the logo presign.
    website: z.string().url().nullable().optional(),
    foundedYear: FoundedYear.nullable().optional(),
    logoKey: z.string().trim().min(1).max(300).nullable().optional(),
  });
export type UpdateProducerProfileInput = z.infer<
  typeof UpdateProducerProfileInput
>;

export const ProducerPublicView = z.object({
  id: z.string(),
  companyName: z.string(),
  companyType: z.enum(ProducerCompanyTypeValues),
  governorate: z.string(),
  website: z.string().url().nullable(),
  verified: z.boolean(),
  // ON-SET Phase 9. Both null for a producer who never said.
  logoUrl: z.string().url().nullable(),
  foundedYear: z.number().int().nullable(),
  // Cached reputation. Null avg until the first rating lands (count 0)
  // so clients can hide the stars instead of showing a fake 0.0.
  ratingAvg: z.number().nullable(),
  ratingCount: z.number().int(),

  // --- Trust surfaces (ON-SET Phase 6) ---------------------------------
  // What the platform actually checked, and when. Renders as
  // "Film Syndicate licence #4471 · checked 12 Jun 2026". Both null for a
  // producer who was verified before Phase 6 recorded reference numbers —
  // the `verified` flag still stands on its own.
  referenceNumber: z.string().nullable(),
  verifiedAt: z.string().datetime().nullable(),
  // Published projects. A cheap, honest proxy for "have they actually cast
  // anything" that cannot be inflated by spending.
  projectsCount: z.number().int(),
  // Percentage of completed PAID bookings the talent reported as paid on
  // time. **Null below TRUST_PAID_ATTESTATION_MIN_SAMPLE** — never 0.
  // Returning 0 for "nobody has answered yet" would libel a producer who
  // has simply never been asked. This number is talent-reported, not
  // verified; UI copy must say so.
  paidOnTimePct: z.number().int().min(0).max(100).nullable(),
});
export type ProducerPublicView = z.infer<typeof ProducerPublicView>;

/**
 * What the producer sees of their OWN account (ON-SET Phase 9).
 *
 * `city` is deliberately absent from ProducerPublicView — light contexts
 * like the Explore card should not pay for it — but the owner's account
 * screen and its edit form both need it. Without this the edit form opened
 * with an empty city and its Save button stayed disabled, so a producer
 * could not re-save their profile without re-picking a city they had
 * already given.
 */
export const ProducerOwnView = ProducerPublicView.extend({
  city: z.string(),
  memberSince: z.string().datetime(),
  // Round 4 set 2. The verification state itself is
  // GET /v1/verifications/me/summary.
  entityType: z.enum(ProducerEntityTypeValues),
});
export type ProducerOwnView = z.infer<typeof ProducerOwnView>;

// =============================================================================
// Lifetime stats (ON-SET Phase 9) — the producer's own account screen.
// -----------------------------------------------------------------------------
// Everything here is work that actually happened. Nothing counts a draft, an
// intention, or anything a producer could inflate without casting someone:
// a project counts once it has been published, a booking once it completed.
//
// These are the producer's OWN numbers, not a public brag surface — the
// public view carries `projectsCount` and the rating, and nothing here is
// added to it.
// =============================================================================
export const ProducerLifetimeStats = z.object({
  /** PUBLISHED and CLOSED both count — wrapping a project is finishing it. */
  projectsPublished: z.number().int(),
  /** Bookings that reached COMPLETED. */
  rolesCast: z.number().int(),
  /** Distinct talents with at least one COMPLETED booking. */
  talentBooked: z.number().int(),
  /** Applications received across every role this producer ever opened. */
  applicationsReceived: z.number().int(),
});
export type ProducerLifetimeStats = z.infer<typeof ProducerLifetimeStats>;

// =============================================================================
// Plan preview (ON-SET Phase 9) — a screen, not a purchase.
// -----------------------------------------------------------------------------
// There is no IAP surface in this phase and nothing here starts a payment.
//
// `priceEgpPerMonth` is NULL unless the deployment configures it. A price is
// a promise, and rendering a placeholder figure as though it were settled is
// how a number nobody approved ends up quoted back at you. The screen says
// pricing is not final rather than inventing one.
// =============================================================================
export const ProducerPlanView = z.object({
  /** Stable id the client maps to its own copy. */
  id: z.literal("PRO"),
  priceEgpPerMonth: z.number().int().positive().nullable(),
  /** Feature keys — the client owns the wording, in both languages. */
  featureKeys: z.array(z.string()),
});
export type ProducerPlanView = z.infer<typeof ProducerPlanView>;

/**
 * What the preview lists. Kept server-side so the two clients cannot drift
 * on what the plan claims to include.
 */
export const PRODUCER_PLAN_FEATURE_KEYS = [
  "unlimitedProjects",
  "prioritySupport",
  "advancedSearch",
  "teamSeats",
] as const;
