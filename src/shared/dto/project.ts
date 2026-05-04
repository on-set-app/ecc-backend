import { z } from 'zod';

import {
  DialectValues,
  GenderValues,
  PayStatusValues,
  ProjectStatusValues,
  ProjectTypeValues,
  TalentCategoryValues,
} from '../enums';

// =============================================================================
// Phase 2 — Projects & Roles DTOs.
// -----------------------------------------------------------------------------
// Convention follows verification.ts: Zod schema + z.infer type share the
// same exported name. View shapes always serialize Date as ISO datetime
// strings; nullable fields use .nullable() not .optional().
// =============================================================================

const TitleAr = z.string().trim().min(2).max(120);
// Optional English variants accept null on PATCH so producers can clear them.
const TitleEn = z.string().trim().min(2).max(120).nullable().optional();
const DescriptionAr = z.string().trim().min(10).max(5000);
const DescriptionEn = z.string().trim().min(10).max(5000).nullable().optional();
const City = z.string().trim().min(1).max(80);
const Governorate = z.string().trim().min(1).max(80);

// =============================================================================
// CreateProjectInput — opens a DRAFT.
// Title/description Arabic required; English optional. Shoot dates optional
// at create-time so producers can scaffold a project before knowing the
// schedule. .refine guarantees shootEnd >= shootStart when both are set.
// =============================================================================
export const CreateProjectInput = z
  .object({
    titleAr: TitleAr,
    titleEn: TitleEn,
    type: z.enum(ProjectTypeValues),
    descriptionAr: DescriptionAr,
    descriptionEn: DescriptionEn,
    city: City,
    governorate: Governorate,
    shootStart: z.string().datetime().optional(),
    shootEnd: z.string().datetime().optional(),
  })
  .refine(
    (d) =>
      d.shootStart === undefined ||
      d.shootEnd === undefined ||
      new Date(d.shootEnd).getTime() >= new Date(d.shootStart).getTime(),
    { path: ['shootEnd'], message: 'shootEnd must be on or after shootStart' },
  );
export type CreateProjectInput = z.infer<typeof CreateProjectInput>;

// =============================================================================
// UpdateProjectInput — partial edits while DRAFT (or REJECTED → bumps to
// DRAFT atomically). All fields optional; shootEnd >= shootStart constraint
// applies when both are present in the same patch.
// =============================================================================
export const UpdateProjectInput = z
  .object({
    titleAr: TitleAr.optional(),
    titleEn: TitleEn,
    type: z.enum(ProjectTypeValues).optional(),
    descriptionAr: DescriptionAr.optional(),
    descriptionEn: DescriptionEn,
    city: City.optional(),
    governorate: Governorate.optional(),
    shootStart: z.string().datetime().nullable().optional(),
    shootEnd: z.string().datetime().nullable().optional(),
  })
  .refine(
    (d) => {
      const hasStart = d.shootStart !== undefined && d.shootStart !== null;
      const hasEnd = d.shootEnd !== undefined && d.shootEnd !== null;
      if (!hasStart || !hasEnd) return true;
      return new Date(d.shootEnd as string).getTime() >= new Date(d.shootStart as string).getTime();
    },
    { path: ['shootEnd'], message: 'shootEnd must be on or after shootStart' },
  );
export type UpdateProjectInput = z.infer<typeof UpdateProjectInput>;

// =============================================================================
// ListMyProjectsQuery — producer-side scoped list. Status filter optional;
// when omitted, returns every status.
// =============================================================================
export const ListMyProjectsQuery = z.object({
  status: z.enum(ProjectStatusValues).optional(),
});
export type ListMyProjectsQuery = z.infer<typeof ListMyProjectsQuery>;

// =============================================================================
// ListProjectsAdminQuery — admin queue. Defaults to PENDING_REVIEW client-side.
// =============================================================================
export const ListProjectsAdminQuery = z.object({
  status: z.enum(ProjectStatusValues).optional(),
});
export type ListProjectsAdminQuery = z.infer<typeof ListProjectsAdminQuery>;

// =============================================================================
// RejectProjectInput — admin must supply a reason so the producer knows
// what to fix.
// =============================================================================
export const RejectProjectInput = z.object({
  reason: z.string().trim().min(2).max(500),
});
export type RejectProjectInput = z.infer<typeof RejectProjectInput>;

// =============================================================================
// AddRoleInput — nested-create body. Used at POST /projects/:id/roles.
// =============================================================================
export const AddRoleInput = z
  .object({
    titleAr: TitleAr,
    titleEn: TitleEn,
    headcount: z.number().int().positive().max(99).default(1),
    gender: z.enum(GenderValues).optional(),
    ageMin: z.number().int().min(0).max(120).optional(),
    ageMax: z.number().int().min(0).max(120).optional(),
    category: z.enum(TalentCategoryValues),
    requiredSkills: z.array(z.string().trim().min(1).max(60)).max(20).default([]),
    dialects: z.array(z.enum(DialectValues)).max(5).default([]),
    payStatus: z.enum(PayStatusValues),
    payAmountEgp: z.number().int().nonnegative().max(10_000_000).optional(),
    descriptionAr: DescriptionAr,
    descriptionEn: DescriptionEn,
  })
  .refine(
    (d) => d.ageMin === undefined || d.ageMax === undefined || d.ageMin <= d.ageMax,
    { path: ['ageMax'], message: 'ageMax must be on or after ageMin' },
  )
  .refine(
    (d) => d.payStatus === 'PAID' || d.payAmountEgp === undefined,
    { path: ['payAmountEgp'], message: 'payAmountEgp only applies when payStatus is PAID' },
  );
export type AddRoleInput = z.infer<typeof AddRoleInput>;

// UpdateRoleInput is `AddRoleInput.partial()` minus the cross-field refinements
// (Zod can't apply refines to partial schemas without re-stating them). We
// re-state the key refines so updates can't smuggle invalid combinations
// within a single patch. Cross-state checks (patch vs DB) live in the
// service layer — see ProjectService.updateRole.
export const UpdateRoleInput = z
  .object({
    titleAr: TitleAr.optional(),
    titleEn: TitleEn,
    headcount: z.number().int().positive().max(99).optional(),
    gender: z.enum(GenderValues).nullable().optional(),
    ageMin: z.number().int().min(0).max(120).nullable().optional(),
    ageMax: z.number().int().min(0).max(120).nullable().optional(),
    category: z.enum(TalentCategoryValues).optional(),
    requiredSkills: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
    dialects: z.array(z.enum(DialectValues)).max(5).optional(),
    payStatus: z.enum(PayStatusValues).optional(),
    payAmountEgp: z.number().int().nonnegative().max(10_000_000).nullable().optional(),
    descriptionAr: DescriptionAr.optional(),
    descriptionEn: DescriptionEn,
  })
  .refine(
    (d) => {
      if (d.ageMin === undefined || d.ageMin === null) return true;
      if (d.ageMax === undefined || d.ageMax === null) return true;
      return d.ageMin <= d.ageMax;
    },
    { path: ['ageMax'], message: 'ageMax must be on or after ageMin' },
  )
  // Within-patch payStatus/payAmountEgp consistency. Both checks fire only
  // when the relevant fields appear in the SAME patch — drift between patch
  // and DB state is reconciled in ProjectService.updateRole.
  .refine(
    (d) => {
      // If the patch flips payStatus to non-PAID, payAmountEgp in the same
      // patch must be cleared (null) or omitted. Setting a positive amount
      // alongside a non-PAID status is contradictory.
      if (d.payStatus !== undefined && d.payStatus !== 'PAID') {
        return d.payAmountEgp === undefined || d.payAmountEgp === null;
      }
      return true;
    },
    {
      path: ['payAmountEgp'],
      message: 'payAmountEgp must be cleared when payStatus is not PAID',
    },
  );
export type UpdateRoleInput = z.infer<typeof UpdateRoleInput>;

// =============================================================================
// RoleView — what producer + (later) talent see for one role.
// =============================================================================
export const RoleView = z.object({
  id: z.string(),
  projectId: z.string(),
  titleAr: z.string(),
  titleEn: z.string().nullable(),
  headcount: z.number().int(),
  gender: z.enum(GenderValues).nullable(),
  ageMin: z.number().int().nullable(),
  ageMax: z.number().int().nullable(),
  category: z.enum(TalentCategoryValues),
  requiredSkills: z.array(z.string()),
  dialects: z.array(z.enum(DialectValues)),
  payStatus: z.enum(PayStatusValues),
  payAmountEgp: z.number().int().nullable(),
  descriptionAr: z.string(),
  descriptionEn: z.string().nullable(),
  closedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type RoleView = z.infer<typeof RoleView>;

// =============================================================================
// ProjectView — composite view used everywhere a project is read.
// `roles` is included by default — producer dashboard and admin queue both
// need it; talent feed (Phase 3) will read individual roles via /v1/roles.
// =============================================================================
export const ProjectView = z.object({
  id: z.string(),
  producerId: z.string(),
  titleAr: z.string(),
  titleEn: z.string().nullable(),
  type: z.enum(ProjectTypeValues),
  descriptionAr: z.string(),
  descriptionEn: z.string().nullable(),
  city: z.string(),
  governorate: z.string(),
  shootStart: z.string().datetime().nullable(),
  shootEnd: z.string().datetime().nullable(),
  status: z.enum(ProjectStatusValues),
  rolesFrozen: z.boolean(),
  moderatedAt: z.string().datetime().nullable(),
  moderatedBy: z.string().nullable(),
  // Reviewer-supplied reason on REJECTED. Mirrors the verification pattern.
  rejectionReason: z.string().nullable(),
  roles: z.array(RoleView),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type ProjectView = z.infer<typeof ProjectView>;
