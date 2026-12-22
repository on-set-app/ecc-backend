import { z } from "zod";

import {
  ApplicationStatusValues,
  BookingStatusValues,
  ProducerEntityTypeValues,
  ProfileVisibilityInputValues,
  UserRoleValues,
  VerificationStatusValues,
} from "../enums";

import { HiddenFilter, HiddenState } from "./admin-moderation";
import { MediaAssetView } from "./media";
import { ProducerAdminAccountFields } from "./producer";
import { ProjectView } from "./project";
import { ReportTargetTypeValues, ReportView } from "./report";
import { ProducerVerificationSummary, VerificationView } from "./verification";

// =============================================================================
// Admin user lookup (/v1/admin/users). Mirror in ecc-admin via `yarn sync:shared`.
// Read-only: one page per person so a dispute can be reconstructed without
// opening the database. Every detail read is audited (PII).
// =============================================================================
// 3, not 2: the name/company columns are searched with ILIKE '%q%' and have no
// trigram index yet, so a 2-char query is a full scan. Revisit with pg_trgm.
export const ADMIN_USER_SEARCH_MIN_LENGTH = 3;
export const ADMIN_USER_LIST_PAGE_SIZE = 20;
export const ADMIN_USER_LIST_MAX_PAGE_SIZE = 50;
export const ADMIN_USER_RECENT_LIMIT = 10;

/**
 * Listing + search share one endpoint: no `q` lists everyone newest-first;
 * a `q` (≥ 3 chars) narrows by phone / email / name / company / id.
 * Offset pagination on purpose — the Table shows a total and page numbers.
 */
export const AdminUserListQuery = z
  .object({
    q: z
      .string()
      .trim()
      .max(120)
      .optional()
      .transform((v) => (v ? v : undefined)),
    role: z.enum(UserRoleValues).optional(),
    /** QA 2026-11-02: accounts with a moderation-hidden profile. */
    hidden: HiddenFilter,
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce
      .number()
      .int()
      .min(1)
      .max(ADMIN_USER_LIST_MAX_PAGE_SIZE)
      .default(ADMIN_USER_LIST_PAGE_SIZE),
  })
  .refine(
    (v) => v.q === undefined || v.q.length >= ADMIN_USER_SEARCH_MIN_LENGTH,
    {
      path: ["q"],
      message: `Search needs at least ${ADMIN_USER_SEARCH_MIN_LENGTH} characters`,
    },
  );
export type AdminUserListQuery = z.infer<typeof AdminUserListQuery>;

export const AdminResolveSubjectQuery = z.object({
  // UX phase B8: a GENERAL report has no subject, so it is not a type here.
  subjectType: z.enum(ReportTargetTypeValues),
  subjectId: z.string().trim().min(1).max(64),
});
export type AdminResolveSubjectQuery = z.infer<typeof AdminResolveSubjectQuery>;

export const AdminUserSummary = z.object({
  id: z.string(),
  role: z.enum(UserRoleValues),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  fullName: z.string().nullable(),
  /** Talent displayName or producer companyName — what the public sees. */
  displayName: z.string().nullable(),
  verified: z.boolean(),
  createdAt: z.string().datetime(),
  deletedAt: z.string().datetime().nullable(),
  suspendedAt: z.string().datetime().nullable(),
  suspensionReason: z.string().nullable(),
});
export type AdminUserSummary = z.infer<typeof AdminUserSummary>;

export const AdminUserList = z.object({
  items: z.array(AdminUserSummary),
  total: z.number().int(),
  page: z.number().int(),
  pageSize: z.number().int(),
});
export type AdminUserList = z.infer<typeof AdminUserList>;

// Suspension — confirmed semantics: suspended accounts can sign in and read,
// cannot publish/apply/message, and see the reason + an appeal contact.
export const SUSPENSION_REASON_MIN_LENGTH = 2;
export const SUSPENSION_REASON_MAX_LENGTH = 500;

export const SuspendUserInput = z.object({
  reason: z
    .string()
    .trim()
    .min(SUSPENSION_REASON_MIN_LENGTH)
    .max(SUSPENSION_REASON_MAX_LENGTH),
});
export type SuspendUserInput = z.infer<typeof SuspendUserInput>;

export const UnsuspendUserInput = z.object({
  note: z.string().trim().max(SUSPENSION_REASON_MAX_LENGTH).optional(),
});
export type UnsuspendUserInput = z.infer<typeof UnsuspendUserInput>;

export const AdminTalentProfileView = z
  .object({
    id: z.string(),
    displayName: z.string(),
    stageName: z.string().nullable(),
    slug: z.string().nullable(),
    city: z.string(),
    governorate: z.string(),
    categories: z.array(z.string()),
    dob: z.string().datetime(),
    /** Owner-set visibility (self-delete forces HIDDEN; restore resets it). */
    // UX phase B3a: as stored, so the old APPLICATIONS_ONLY too.
    visibility: z.enum(ProfileVisibilityInputValues),
  })
  .merge(HiddenState);
export const AdminProducerProfileView = z
  .object({
    id: z.string(),
    companyName: z.string(),
    companyType: z.string(),
    city: z.string(),
    governorate: z.string(),
    verified: z.boolean(),
    canSearchTalent: z.boolean(),
    firstProjectApprovedAt: z.string().datetime().nullable(),
    ratingAvg: z.number().nullable(),
    ratingCount: z.number().int(),
    // Round 4 set 3: company or individual, and the business verification
    // case (the shape the admin verification rows carry).
    entityType: z.enum(ProducerEntityTypeValues),
    verificationSummary: ProducerVerificationSummary,
    // UX phase B3b (optional on the wire): as on ProducerPublicView.
    country: z.string().optional(),
    portfolioLinks: z.array(z.string()).optional(),
  })
  .merge(HiddenState)
  // Round 4 set 3: account group and type, contact person, about, links.
  .merge(ProducerAdminAccountFields);
export type AdminProducerProfileView = z.infer<typeof AdminProducerProfileView>;

export const AdminUserApplicationRow = z.object({
  id: z.string(),
  status: z.enum(ApplicationStatusValues),
  roleTitle: z.string(),
  projectId: z.string(),
  projectTitle: z.string(),
  createdAt: z.string().datetime(),
});
export const AdminUserBookingRow = z.object({
  id: z.string(),
  status: z.enum(BookingStatusValues),
  roleTitle: z.string(),
  projectId: z.string(),
  projectTitle: z.string(),
  /** The other party's public name. */
  counterpart: z.string(),
  issuedAt: z.string().datetime(),
});

export const AdminUserDetail = z.object({
  user: AdminUserSummary,
  talentProfile: AdminTalentProfileView.nullable(),
  producerProfile: AdminProducerProfileView.nullable(),
  /**
   * The talent's published gallery, in the order the app shows it. Empty for
   * producers. Carried on the detail payload rather than a separate endpoint
   * because this read is already audited as one PII access — a moderator
   * looking at a person sees what that person published.
   */
  media: z.array(MediaAssetView),
  latestVerificationStatus: z.enum(VerificationStatusValues).nullable(),
  counts: z.object({
    projects: z.number().int(),
    applications: z.number().int(),
    bookings: z.number().int(),
    ratingsReceived: z.number().int(),
    reportsFiled: z.number().int(),
    reportsReceived: z.number().int(),
  }),
  recent: z.object({
    reportsReceived: z.array(ReportView),
    reportsFiled: z.array(ReportView),
    verifications: z.array(VerificationView),
    projects: z.array(ProjectView),
    applications: z.array(AdminUserApplicationRow),
    bookings: z.array(AdminUserBookingRow),
  }),
});
export type AdminUserDetail = z.infer<typeof AdminUserDetail>;
export type AdminUserApplicationRow = z.infer<typeof AdminUserApplicationRow>;
export type AdminUserBookingRow = z.infer<typeof AdminUserBookingRow>;
