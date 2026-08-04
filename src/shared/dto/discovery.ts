import { z } from 'zod';

import {
  ApplicationStatusValues,
  GenderValues,
  PayStatusValues,
  ProjectTypeValues,
  TalentCategoryValues,
} from '../enums';

import { TalentCategoryField } from './category';

// =============================================================================
// Discovery — Sprint 5 talent-side role browse.
// -----------------------------------------------------------------------------
// Talent paginates open roles (parent project PUBLISHED, role.closedAt null).
// Optional facets (category / gender / governorate) — keeps the surface
// useful for talents who want to drill into a specific casting type.
// Skill-based ranking + dialect match come in a later sprint.
// =============================================================================

export const DiscoverRolesQuery = z.object({
  // Accepts legacy values from shipped clients; normalized to canonical.
  category: TalentCategoryField.optional(),
  gender: z.enum(GenderValues).optional(),
  governorate: z.string().trim().min(1).max(80).optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type DiscoverRolesQuery = z.infer<typeof DiscoverRolesQuery>;

// Producer trust signal embedded in every discovery card. Talent uses this
// to decide whether the casting call is from a verified studio worth
// applying to.
export const DiscoverRoleProducer = z.object({
  id: z.string(),
  companyName: z.string(),
  verified: z.boolean(),
});
export type DiscoverRoleProducer = z.infer<typeof DiscoverRoleProducer>;

export const DiscoverRoleProject = z.object({
  id: z.string(),
  title: z.string(),
  type: z.enum(ProjectTypeValues),
  city: z.string(),
  governorate: z.string(),
  shootStart: z.string().datetime().nullable(),
  shootEnd: z.string().datetime().nullable(),
  producer: DiscoverRoleProducer,
});
export type DiscoverRoleProject = z.infer<typeof DiscoverRoleProject>;

/**
 * Compact role row for the discovery feed. Carries enough to make the
 * "should I tap into this?" decision (title + project context + pay +
 * age range + gender) without dragging the full role description.
 */
export const DiscoverRoleView = z.object({
  id: z.string(),
  title: z.string(),
  // Deprecated scalar (= categories[0]) kept for shipped clients.
  category: z.enum(TalentCategoryValues),
  // ON-SET Phase 2: multi-category targeting — always canonical.
  categories: z.array(z.enum(TalentCategoryValues)),
  gender: z.enum(GenderValues).nullable(),
  ageMin: z.number().int().nullable(),
  ageMax: z.number().int().nullable(),
  payStatus: z.enum(PayStatusValues),
  payAmountEgp: z.number().int().nullable(),
  headcount: z.number().int(),
  description: z.string(),
  createdAt: z.string().datetime(),
  project: DiscoverRoleProject,
  // Application state for the requesting talent (null when the actor
  // hasn't applied to this role). Lets the role detail screen show
  // "You applied — Submitted" instead of an Apply CTA without a 2nd
  // round-trip to /v1/applications/me.
  myApplicationStatus: z.enum(ApplicationStatusValues).nullable(),
});
export type DiscoverRoleView = z.infer<typeof DiscoverRoleView>;

export const DiscoverRolesResult = z.object({
  items: z.array(DiscoverRoleView),
  nextCursor: z.string().nullable(),
});
export type DiscoverRolesResult = z.infer<typeof DiscoverRolesResult>;
