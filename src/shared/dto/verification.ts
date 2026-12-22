import { z } from "zod";

import {
  EGYPT_TAX_ID_DIGITS,
  VERIFICATION_DOC_MAX_BYTES,
  VERIFICATION_REFERENCE_MAX_LENGTH,
} from "../constants/trust";
import {
  isVerificationBackRequiredKind,
  isVerificationLinkKind,
  isVerificationTwoSidedKind,
  ProducerAccountGroupValues,
  ProducerEntityTypeValues,
  ProducerVerificationStateValues,
  UserRoleValues,
  VerificationKindValues,
  VerificationStatusValues,
} from "../enums";

// =============================================================================
// Verification DTOs.
// -----------------------------------------------------------------------------
// ON-SET Phase 6 split verification evidence into two channels that must
// never mix:
//
//   LINK kinds (PORTFOLIO_URL, REFERENCE) — the user points at something they
//   already publish. We store a URL. Nothing is ours to protect or delete.
//
//   DOCUMENT kinds (FILM_SYNDICATE, COMMERCIAL_REGISTRY, NATIONAL_ID,
//   PASSPORT) — the user hands us a scan of a government document. We store
//   an object KEY under a private prefix, mint a short-lived signed URL for
//   exactly one reviewer, and destroy the object once the decision is
//   recorded (PDPL 151/2020: keep the verdict, not the identity document).
//
// A row carries one channel or the other. Both set is not "belt and braces",
// it is ambiguous provenance — the reviewer would not know which artefact
// they approved.
// =============================================================================

/** Content types a reviewer can actually read. */
export const VerificationDocContentTypeValues = [
  "image/jpeg",
  "image/png",
  "application/pdf",
] as const;

export const CreateVerificationDocUrlInput = z.object({
  contentType: z.enum(VerificationDocContentTypeValues),
  sizeBytes: z.number().int().positive().max(VERIFICATION_DOC_MAX_BYTES),
});
export type CreateVerificationDocUrlInput = z.infer<
  typeof CreateVerificationDocUrlInput
>;

/**
 * ⚠️ There is deliberately NO `publicUrl` field here.
 *
 * The media pipeline's equivalent response carries one, and copying that
 * shape "for symmetry" is the single most likely way an identity document
 * acquires a permanent public link. Identity documents have no public URL.
 * This response is the only place one could leak from, so the field does not
 * exist to be forwarded.
 */
export const VerificationDocUrlView = z.object({
  key: z.string(),
  uploadUrl: z.string(),
  expiresAt: z.string().datetime(),
  headers: z.record(z.string(), z.string()),
});
export type VerificationDocUrlView = z.infer<typeof VerificationDocUrlView>;

/** Eastern Arabic (٠-٩) and Persian (۰-۹) digits, as an Arabic keyboard types them. */
const NON_LATIN_DIGITS = /[\u0660-\u0669\u06F0-\u06F9]/g;

/**
 * What may sit between or around the digits: whitespace, a hyphen, the dashes
 * U+2010–2015, a minus sign (U+2212), and the direction marks an Arabic
 * keyboard or a paste carries (U+061C, U+200E/F, U+202A–202E, U+2066–2069).
 * Kept identical to the app's copy of this rule (ecc-mobile, round 4 set 2).
 */
const TAX_ID_SEPARATORS =
  /[\s\-\u2010-\u2015\u2212\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * Round 4 set 2 — the Egyptian tax registration number on a TAX_ID row.
 * Accepts the printed form (123-456-789, spaces, dashes, a minus sign,
 * direction marks, Arabic-keyboard digits) and yields the nine digits, which
 * is what is stored and returned. Returns null for anything that is not
 * exactly nine digits once separators are removed.
 */
export function normalizeTaxIdNumber(raw: string): string | null {
  const digits = raw
    .replace(NON_LATIN_DIGITS, (d) => String(d.charCodeAt(0) & 0xf))
    .replace(TAX_ID_SEPARATORS, "");
  return new RegExp(`^\\d{${EGYPT_TAX_ID_DIGITS}}$`).test(digits)
    ? digits
    : null;
}

export const TaxIdNumberInput = z
  .string()
  .max(32)
  .transform((raw, ctx) => {
    const normalized = normalizeTaxIdNumber(raw);
    if (normalized === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `taxIdNumber must be a ${EGYPT_TAX_ID_DIGITS}-digit Egyptian tax registration number`,
      });
      return z.NEVER;
    }
    return normalized;
  });

export const CreateVerificationInput = z
  .object({
    kind: z.enum(VerificationKindValues),
    /** LINK kinds only. */
    // QA 2026-11-02: `javascript:` parsed as a URL and reached the admin
    // panel as a clickable link. Web links only.
    documentUrl: z
      .string()
      .trim()
      .url()
      .max(2048)
      .refine((url) => /^https?:\/\//i.test(url), {
        message: "documentUrl must be an http(s) link",
      })
      .optional(),
    /** DOCUMENT kinds only — a private object key from /verifications/upload-url. */
    documentKey: z.string().trim().min(1).max(512).optional(),
    /**
     * Two-sided kinds only (NATIONAL_ID, REPRESENTATIVE_ID) — the reverse
     * side. Required for REPRESENTATIVE_ID, and for a producer's NATIONAL_ID
     * (checked by the server, which knows who is filing). A different upload
     * from documentKey; neither key may already be on another verification
     * (400 VALIDATION_FAILED).
     */
    backKey: z.string().trim().min(1).max(512).optional(),
    /**
     * TAX_ID only, and required there: the tax registration number. Nine
     * digits; dashes, spaces and Arabic-keyboard digits are accepted and
     * normalised away. Kept after the scan is destroyed.
     */
    taxIdNumber: TaxIdNumberInput.optional(),
    // Optional free-text "what should we look at" hint, e.g. an IMDb credit
    // ID for PORTFOLIO_URL or a contact name for REFERENCE.
    note: z.string().trim().max(500).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.kind === "TAX_ID" && value.taxIdNumber === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["taxIdNumber"],
        message: "TAX_ID requires taxIdNumber",
      });
    }
    if (value.kind !== "TAX_ID" && value.taxIdNumber !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["taxIdNumber"],
        message: `${value.kind} does not carry a tax registration number`,
      });
    }

    const isLink = isVerificationLinkKind(value.kind);

    if (isLink) {
      if (!value.documentUrl) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["documentUrl"],
          message: `${value.kind} requires documentUrl`,
        });
      }
      if (value.documentKey || value.backKey) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["documentKey"],
          message: `${value.kind} is a link kind and cannot carry an uploaded document`,
        });
      }
      return;
    }

    if (!value.documentKey) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["documentKey"],
        message: `${value.kind} requires an uploaded document`,
      });
    }
    if (value.documentUrl) {
      // The whole point of the split: a scan must never be reachable by URL.
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["documentUrl"],
        message: `${value.kind} is a document kind and cannot carry a public URL`,
      });
    }
    if (value.backKey && !isVerificationTwoSidedKind(value.kind)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["backKey"],
        message: `${value.kind} has no reverse side`,
      });
    }
    if (!value.backKey && isVerificationBackRequiredKind(value.kind)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["backKey"],
        message: `${value.kind} requires both sides (documentKey and backKey)`,
      });
    }
    // Round 4 set 2: two sides are two uploads. The server also refuses a
    // key another verification row already uses.
    if (value.backKey && value.backKey === value.documentKey) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["backKey"],
        message: "backKey must be a different upload from documentKey",
      });
    }
  });
export type CreateVerificationInput = z.infer<typeof CreateVerificationInput>;

export const StartIdentityVerificationInput = z.object({
  language: z.enum(["en", "ar"]).default("en"),
});
export type StartIdentityVerificationInput = z.infer<
  typeof StartIdentityVerificationInput
>;
/**
 * How an individual producer files its national ID (round 4 set 2):
 *   DIDIT   the camera check, filed as NATIONAL_ID — only while Didit is
 *           enabled AND live. A pass waits for an admin, who can approve it
 *           only because it is live.
 *   UPLOAD  photos through /verifications/upload-url → POST /verifications:
 *           NATIONAL_ID with both sides (documentKey + backKey).
 * Since 2026-12-17 (owner) only the NATIONAL_ID verifies an individual
 * producer. A PASSPORT is still accepted by upload, as an optional document
 * that never grants, renews or moves the dates.
 * A sandbox check can never verify a producer, so sandbox means UPLOAD.
 * Talents and company documents are unaffected (talents follow `enabled`).
 */
export const ProducerIdMethodValues = ["DIDIT", "UPLOAD"] as const;
export type ProducerIdMethod = (typeof ProducerIdMethodValues)[number];

/** GET /v1/verifications/identity/config. */
export const IdentityConfigView = z.object({
  /** Didit is on (sandbox or live): a talent verifies with the camera. */
  enabled: z.boolean(),
  environment: z.enum(["disabled", "sandbox", "live"]),
  /** Round 4 set 2: which path an individual producer's ID takes. */
  producerIdMethod: z.enum(ProducerIdMethodValues),
});
export type IdentityConfigView = z.infer<typeof IdentityConfigView>;

export const IdentitySessionView = z.object({
  verificationId: z.string(),
  sessionToken: z.string().min(1),
  url: z.string().url().nullable(),
  environment: z.enum(["sandbox", "live"]),
  providerStatus: z.string(),
});
export type IdentitySessionView = z.infer<typeof IdentitySessionView>;

export const VerificationView = z.object({
  provider: z.enum(["MANUAL", "DIDIT"]).optional(),
  providerEnvironment: z.enum(["sandbox", "live"]).nullable().optional(),
  providerStatus: z.string().nullable().optional(),
  id: z.string(),
  kind: z.enum(VerificationKindValues),
  // Null for document kinds. Legacy producer rows filed before Phase 6 are
  // document kinds carrying a pasted URL — the mapper preserves that shape
  // rather than inventing a key we have no bytes for.
  documentUrl: z.string().nullable(),
  // True while a stored scan still exists. Goes false once the retention job
  // has destroyed it. `documentKey` itself is NEVER on the wire: the owner
  // has no use for it and exposing it invites a client to build a URL.
  hasDocument: z.boolean(),
  documentDeletedAt: z.string().datetime().nullable(),
  note: z.string().nullable(),
  status: z.enum(VerificationStatusValues),
  reviewedAt: z.string().datetime().nullable(),
  // QA 2026-11-02: always null outside /v1/admin/** — an admin's user id is
  // not the applicant's business. Admin rows carry `reviewer` instead.
  reviewedBy: z.string().nullable(),
  expiresAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  // Reviewer-supplied reason on REJECTED. PENDING/APPROVED → null.
  rejectionReason: z.string().nullable(),
  // Reviewer-entered licence/registry number on APPROVED. Producer-facing:
  // this is what renders as "Film Syndicate licence #4471".
  referenceNumber: z.string().nullable(),
  // Round 4 set 2: the tax registration number the producer entered, nine
  // digits. TAX_ID rows only; null on every other kind.
  taxIdNumber: z.string().nullable(),
});
export type VerificationView = z.infer<typeof VerificationView>;

/**
 * Round 4 set 2 — GET /v1/verifications/me/summary (producers only), the
 * one place the producer app reads its verification state from.
 *
 *   state        APPROVED   verified and the approval has not ended
 *                REJECTED   a required document's latest review is a rejection
 *                EXPIRED    a requirement is unmet and the approval has
 *                           reached its end (expiresAt <= now)
 *                NOT_SUBMITTED  a requirement is unmet otherwise (never
 *                           approved, or the badge was taken away by an
 *                           entityType change while the approval still ran)
 *                PENDING    everything required is filed, some awaits review
 *   approvedAt / expiresAt   ISO; null unless state is APPROVED or EXPIRED.
 *                expiresAt = approvedAt + 12 months.
 *   missingKinds every kind that would satisfy a requirement that has no
 *                counting document (none, or the latest was rejected, or its
 *                approval is from an ended cycle or over 90 days old). When
 *                APPROVED: empty, except in the 30 days before expiresAt,
 *                where it lists what has nothing filed for the renewal yet.
 * Required (owner, 2026-12-17): the national ID only — REPRESENTATIVE_ID for
 * a company, NATIONAL_ID for an individual — so missingKinds is at most that
 * one kind. Optional documents (a company's registry, tax card, licence and
 * agency credentials; an individual's passport) are never listed, and a
 * rejected one does not make the state REJECTED.
 */
export const ProducerVerificationSummary = z.object({
  state: z.enum(ProducerVerificationStateValues),
  approvedAt: z.string().datetime().nullable(),
  expiresAt: z.string().datetime().nullable(),
  missingKinds: z.array(z.enum(VerificationKindValues)),
});
export type ProducerVerificationSummary = z.infer<
  typeof ProducerVerificationSummary
>;

// Admin queue rows additionally say WHO filed the verification — a reviewer
// cannot judge an anonymous document. Admin-only surface (/v1/admin/**).
export const AdminVerificationApplicant = z.object({
  userId: z.string(),
  role: z.enum(UserRoleValues),
  fullName: z.string().nullable(),
  phone: z.string().nullable(),
});
export type AdminVerificationApplicant = z.infer<
  typeof AdminVerificationApplicant
>;

// QA 2026-11-02: the reviewer needs to see WHO the document should match —
// the profile name, photo and date of birth — and who decided, when.
export const AdminVerificationProfile = z.object({
  kind: z.enum(["TALENT", "PRODUCER"]),
  /** TalentProfile.id or ProducerProfile.id. */
  id: z.string(),
  /** Talent displayName or producer companyName. */
  displayName: z.string(),
  photoUrl: z.string().nullable(),
  /** Calendar date (YYYY-MM-DD), talents only — never a timestamp. */
  dob: z.string().nullable(),
  /** Round 4 set 2, producers only (null for talents). */
  entityType: z.enum(ProducerEntityTypeValues).nullable(),
  /** Round 4 set 2, producers only (null for talents): the whole case's state. */
  verificationSummary: ProducerVerificationSummary.nullable(),
  // Round 4 set 3, producers only (null for talents): who the documents
  // should match — the account group and type, and the contact person.
  accountGroup: z.enum(ProducerAccountGroupValues).nullable(),
  accountTypeKey: z.string().nullable(),
  contactName: z.string().nullable(),
  jobTitle: z.string().nullable(),
  // UX phase B7, talents only: true when the profile is a child's managed by
  // the account holder, so the ID under review is the guardian's (approving
  // it approves the guardian consent) and dob above is the child's. ABSENT
  // otherwise. guardianName: the name the guardian gave at setup.
  guardianManaged: z.literal(true).optional(),
  guardianName: z.string().optional(),
});
export type AdminVerificationProfile = z.infer<typeof AdminVerificationProfile>;

export const AdminVerificationReviewer = z.object({
  userId: z.string(),
  email: z.string().nullable(),
  fullName: z.string().nullable(),
});
export type AdminVerificationReviewer = z.infer<
  typeof AdminVerificationReviewer
>;

export const AdminVerificationView = VerificationView.extend({
  // Follow-up #9: true while a stored back side still exists, the way
  // hasDocument is for the front. NATIONAL_ID may be filed with the front
  // only, so a two-sided kind alone does not say a back side is there.
  // Optional so a client built before it reads an older response.
  hasBackDocument: z.boolean().optional(),
  applicant: AdminVerificationApplicant,
  profile: AdminVerificationProfile.nullable(),
  reviewer: AdminVerificationReviewer.nullable(),
});
export type AdminVerificationView = z.infer<typeof AdminVerificationView>;

// Admin-only: list filter.
export const ListVerificationsQuery = z.object({
  status: z.enum(VerificationStatusValues).optional(),
});
export type ListVerificationsQuery = z.infer<typeof ListVerificationsQuery>;

/**
 * Admin-only: approve. `referenceNumber` is optional because only licence
 * kinds (VERIFICATION_LICENCE_KINDS) have one worth publishing on the
 * producer trust card. A personal ID's number must never be entered here:
 * approving a VERIFICATION_PERSONAL_ID_KINDS row with a referenceNumber is a
 * 400 VALIDATION_FAILED.
 */
export const ApproveVerificationInput = z.object({
  referenceNumber: z
    .string()
    .trim()
    .min(1)
    .max(VERIFICATION_REFERENCE_MAX_LENGTH)
    .optional(),
});
export type ApproveVerificationInput = z.infer<typeof ApproveVerificationInput>;

// Admin-only: rejection requires a reason so the user knows what to fix.
// Since Phase 6 destroys the document on decision, a re-submission means a
// fresh capture — the reason has to be specific enough to act on blind.
export const RejectVerificationInput = z.object({
  reason: z.string().trim().min(2).max(500),
});
export type RejectVerificationInput = z.infer<typeof RejectVerificationInput>;

/** Admin-only: which side of a two-sided document to read. */
export const VerificationDocumentSideValues = ["front", "back"] as const;
export type VerificationDocumentSide =
  (typeof VerificationDocumentSideValues)[number];

export const ReadVerificationDocumentQuery = z.object({
  side: z.enum(VerificationDocumentSideValues).default("front"),
});
export type ReadVerificationDocumentQuery = z.infer<
  typeof ReadVerificationDocumentQuery
>;

/**
 * Admin-only: a short-lived signed read URL. Expires — do not cache, do not
 * persist, do not paste into a ticket.
 */
export const VerificationDocumentView = z.object({
  url: z.string(),
  expiresAt: z.string().datetime(),
});
export type VerificationDocumentView = z.infer<typeof VerificationDocumentView>;
