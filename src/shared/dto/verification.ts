import { z } from "zod";

import {
  VERIFICATION_DOC_MAX_BYTES,
  VERIFICATION_REFERENCE_MAX_LENGTH,
} from "../constants/trust";
import {
  isVerificationLinkKind,
  isVerificationTwoSidedKind,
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
    /** NATIONAL_ID only — the reverse side. */
    backKey: z.string().trim().min(1).max(512).optional(),
    // Optional free-text "what should we look at" hint, e.g. an IMDb credit
    // ID for PORTFOLIO_URL or a contact name for REFERENCE.
    note: z.string().trim().max(500).optional(),
  })
  .superRefine((value, ctx) => {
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
  });
export type CreateVerificationInput = z.infer<typeof CreateVerificationInput>;

export const StartIdentityVerificationInput = z.object({
  language: z.enum(["en", "ar"]).default("en"),
});
export type StartIdentityVerificationInput = z.infer<
  typeof StartIdentityVerificationInput
>;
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
});
export type VerificationView = z.infer<typeof VerificationView>;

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
 * kinds have one worth publishing — a national ID number must never be
 * entered here, since this field is public on the producer trust card.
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
