import { z } from "zod";

import { ProducerAccountGroupValues, ProducerEntityTypeValues } from "../enums";
import { isCountryCode } from "../taxonomy/countries";
import { PRODUCER_ACCOUNT_TYPE_KEY_MAX_LENGTH } from "../taxonomy/producer-account-types";
import { MEDIA_ALLOWED_IMAGE_TYPES, MEDIA_MAX_IMAGE_BYTES } from "./media";
import { SafeDisplayNameField } from "./name";
import { SocialLink, SocialLinksInput } from "./talent";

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

// --- Round 4 set 3: sign-up extras (contract §5.1) ---------------------------
export const PRODUCER_CONTACT_FIELD_MIN_LENGTH = 2;
export const PRODUCER_CONTACT_FIELD_MAX_LENGTH = 80;
export const PRODUCER_ABOUT_MAX_LENGTH = 1000;

/** The person behind an organisation, and their title. Trimmed, 2..80. */
const ContactField = SafeDisplayNameField(
  PRODUCER_CONTACT_FIELD_MIN_LENGTH,
  PRODUCER_CONTACT_FIELD_MAX_LENGTH,
);
const About = z.string().trim().max(PRODUCER_ABOUT_MAX_LENGTH);
const AccountTypeKey = z
  .string()
  .trim()
  .min(1)
  .max(PRODUCER_ACCOUNT_TYPE_KEY_MAX_LENGTH);

// --- UX phase B3b: links and country ----------------------------------------
export const PRODUCER_LINK_MAX_LENGTH = 300;
export const PRODUCER_PORTFOLIO_LINKS_MAX = 5;
/**
 * Outside Egypt the governorate and city are free text, at most this long
 * once control, bidi and invisible characters are stripped (the server
 * checks it, with the country: see `governorate` below).
 */
export const PRODUCER_PLACE_MAX_LENGTH = 80;

/** An absolute https URL with a host, as typed (no normalisation). */
function isHttpsLink(value: string): boolean {
  if (!/^https:\/\/[^/?#\s]/i.test(value)) return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * An https link (website, portfolio). Trimmed, at most 300 characters.
 * `http://` is upgraded to `https://` rather than refused: older builds send
 * whatever the producer typed. Any other scheme, or no URL, is refused.
 * Exported for the PATCH website check (see UpdateProducerProfileInput).
 */
export const ProducerHttpsLink = z
  .string()
  .trim()
  .transform((value) => value.replace(/^http:\/\//i, "https://"))
  .pipe(
    z
      .string()
      .max(PRODUCER_LINK_MAX_LENGTH)
      .refine(isHttpsLink, { message: "must be an https link" }),
  );

/** Up to five portfolio links, deduplicated (first one kept). */
const PortfolioLinks = z
  .array(ProducerHttpsLink)
  .max(PRODUCER_PORTFOLIO_LINKS_MAX)
  .transform((links) => Array.from(new Set(links)));

/** ISO 3166-1 alpha-2 (shared COUNTRY_CODES), any case in, upper case out. */
const Country = z
  .string()
  .trim()
  .toUpperCase()
  .refine(isCountryCode, { message: "must be an ISO 3166-1 alpha-2 code" });

/**
 * Talent's social-link rules (host allowlist, one link per platform, https,
 * full-array replace), minus WEBSITE: a producer has `website` for that.
 */
export const ProducerSocialLinksInput = SocialLinksInput.superRefine(
  (links, ctx) => {
    links.forEach((link, index) => {
      if (link.platform === "WEBSITE") {
        ctx.addIssue({
          code: "custom",
          path: [index, "platform"],
          message: "WEBSITE is not a producer social link; use `website`",
        });
      }
    });
  },
);
export type ProducerSocialLinksInput = z.infer<typeof ProducerSocialLinksInput>;

const ProducerProfileFields = z.object({
  // QA 2026-11-02: bidi controls stripped, markup refused.
  companyName: SafeDisplayNameField(2, 120),
  /**
   * Set-2 builds' account group. Round 4 set 3: optional; on create exactly
   * one of companyType | accountGroup is required (both only if they agree,
   * see PRODUCER_ACCOUNT_GROUPS). The server keeps it in step with the group
   * and emits it in every view.
   */
  companyType: z.enum(ProducerCompanyTypeValues).optional(),
  city: z.string().trim().min(1),
  // Q2.9: taxonomy key, localised client-side.
  // UX phase B3b: an EgyptGovernorates key while the country (sent, else
  // stored, else EG) is EG; otherwise free text, and so is city (stripped,
  // trimmed, 1..PRODUCER_PLACE_MAX_LENGTH, contact details redacted). The
  // country is only known with the stored row, so the server checks it; a
  // stored value sent back unchanged is always taken.
  governorate: z.string().min(1),
  // UX phase B3b: https only (http upgraded), at most 300 characters.
  website: ProducerHttpsLink.optional(),
  foundedYear: FoundedYear.optional(),
  /**
   * Round 4 set 2 — company or individual; decides which documents the
   * verification needs. It follows the account group (owner Q2): studio,
   * brand and agency → COMPANY, freelance → INDIVIDUAL. Optional: omitted,
   * it is derived from the group (on create, and whenever an update sends
   * companyType or accountGroup). Sent, it must match the group — the one
   * sent, or the stored one — or the call is 400 VALIDATION_FAILED.
   */
  entityType: z.enum(ProducerEntityTypeValues).optional(),
  /**
   * Round 4 set 3: the group decides companyType and entityType. A sent
   * companyType / entityType that disagrees with it is 400 VALIDATION_FAILED.
   */
  accountGroup: z.enum(ProducerAccountGroupValues).optional(),
  /**
   * A live (not archived) type of the account's group, from
   * GET /v1/taxonomy/producer-account-types; otherwise 400
   * PRODUCER_ACCOUNT_TYPE_INVALID, params { accountTypeKey, accountGroup }.
   * An update may re-send the stored key even once it is archived. Omitted:
   * the group's default type (PRODUCER_ACCOUNT_DEFAULT_TYPE_KEYS) on create,
   * and on an update that moves the account to another group.
   */
  accountTypeKey: AccountTypeKey.optional(),
  /**
   * Organisations only: sent non-null for an INDIVIDUAL account → 400
   * VALIDATION_FAILED (path = the field). Optional on the wire (set-2 builds
   * never send them); cleared when the account becomes INDIVIDUAL. Private:
   * the producer and admins see them, talent does not.
   */
  contactName: ContactField.optional(),
  jobTitle: ContactField.optional(),
  /** Public. Contact details in it are redacted, as in a talent bio. */
  about: About.optional(),
  socialLinks: ProducerSocialLinksInput.optional(),
  // UX phase B3b. Public. country defaults to EG; portfolioLinks replaces
  // the stored list.
  country: Country.optional(),
  portfolioLinks: PortfolioLinks.optional(),
});

export const CreateProducerProfileInput = ProducerProfileFields.superRefine(
  (input, ctx) => {
    if (input.companyType === undefined && input.accountGroup === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["accountGroup"],
        message: "send accountGroup (set-2 builds: companyType)",
      });
    }
  },
);
export type CreateProducerProfileInput = z.infer<
  typeof CreateProducerProfileInput
>;

export const UpdateProducerProfileInput =
  ProducerProfileFields.partial().extend({
    // Null clears each of these. `logoKey` is the key from the logo presign.
    // UX phase B3b: `website` keeps the old rule (any URL) here. Older builds
    // send the stored website back on every save, and it may predate the
    // https rule: ProducerService keeps a value equal to the stored one as it
    // is and holds any other to ProducerHttpsLink.
    website: z.string().url().nullable().optional(),
    foundedYear: FoundedYear.nullable().optional(),
    logoKey: z.string().trim().min(1).max(300).nullable().optional(),
    // Round 4 set 3.
    contactName: ContactField.nullable().optional(),
    jobTitle: ContactField.nullable().optional(),
    about: About.nullable().optional(),
    // UX phase B3b: null stores [].
    portfolioLinks: PortfolioLinks.nullable().optional(),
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

  // --- Round 4 set 3 ---------------------------------------------------
  // Labels come from the cached GET /v1/taxonomy/producer-account-types.
  accountGroup: z.enum(ProducerAccountGroupValues),
  accountTypeKey: z.string(),
  about: z.string().nullable(),
  socialLinks: z.array(SocialLink),

  // --- UX phase B3b (optional on the wire) -------------------------------
  // ISO 3166-1 alpha-2; portfolio links in the producer's order.
  country: z.string().optional(),
  portfolioLinks: z.array(z.string()).optional(),
});
export type ProducerPublicView = z.infer<typeof ProducerPublicView>;

/**
 * Round 4 set 3: the account and profile fields every admin view of a
 * producer carries (user detail, project review), so admins see them in
 * review. The contact person is admin- and owner-only.
 */
export const ProducerAdminAccountFields = z.object({
  accountGroup: z.enum(ProducerAccountGroupValues),
  accountTypeKey: z.string(),
  contactName: z.string().nullable(),
  jobTitle: z.string().nullable(),
  about: z.string().nullable(),
  socialLinks: z.array(SocialLink),
});
export type ProducerAdminAccountFields = z.infer<
  typeof ProducerAdminAccountFields
>;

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
  // Round 4 set 3: organisations only (null for an INDIVIDUAL). Never on the
  // public view.
  contactName: z.string().nullable(),
  jobTitle: z.string().nullable(),
  // UX phase B3b: the account's phone (written by PUT /v1/me/phone), so the
  // edit form opens filled. The owner's eyes only: never on the public view.
  phone: z.string().nullable().optional(),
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
