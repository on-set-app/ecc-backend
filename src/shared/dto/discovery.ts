import { z } from "zod";

import { EgyptGovernorates } from "../taxonomy/egypt";
import {
  ProjectTypeGroupSlugField,
  ProjectTypeKeyField,
} from "../taxonomy/project-types";
import {
  DISCOVER_QUERY_MAX_LENGTH,
  DISCOVER_QUERY_MIN_LENGTH,
} from "../constants/discovery";
import {
  ApplicationStatusValues,
  DiscoverSortValues,
  GenderValues,
  PayStatusValues,
  ProducerAccountGroupValues,
  ProjectTypeValues,
  ShootModeValues,
  StoredGenderValues,
  TalentCategoryValues,
} from "../enums";

import { TalentCategoryField } from "./category";
import { RoleCriteriaViewFields } from "./project";
import { QueryTrue, repeatableQuery, SocialLink } from "./talent";

// =============================================================================
// Discovery — Sprint 5 talent-side role browse.
// -----------------------------------------------------------------------------
// Talent paginates open roles (parent project PUBLISHED, role.closedAt null).
// Optional facets (category / gender / governorate) — keeps the surface
// useful for talents who want to drill into a specific casting type.
// Skill-based ranking + dialect match come in a later sprint.
// =============================================================================

/**
 * The feed query's fields, before the cross-field rule below. Exported so
 * `.pick` keeps working (SavedRolesQuery, SavedSearchFilters); parse with
 * DiscoverRolesQuery.
 */
export const DiscoverRolesQueryFields = z.object({
  // Accepts legacy values from shipped clients; normalized to canonical.
  category: TalentCategoryField.optional(),
  // UX phase B3a: either gender list. It matches Role.gender on the list
  // shipped builds know (roleGendersFound): OTHER, NON_BINARY and
  // PREFER_NOT_TO_SAY all find the roles asking for neither male nor female.
  gender: z.enum(StoredGenderValues).optional(),
  governorate: z.enum(EgyptGovernorates).optional(),
  // --- ON-SET Phase 7 -------------------------------------------------
  // Free text across role title, role description and project title.
  q: z
    .string()
    .trim()
    .min(DISCOVER_QUERY_MIN_LENGTH)
    .max(DISCOVER_QUERY_MAX_LENGTH)
    .optional(),
  // A talent narrowing to paid work is stating THEIR preference, applied
  // after ranking. That is the opposite of the platform ordering by pay —
  // see the header of shared/matching/role-match.ts. Keeping both in one
  // file is deliberate: the distinction only stays clear if it is visible.
  payStatus: z.enum(PayStatusValues).optional(),
  // Legacy: every project whose type key's legacyType equals it.
  projectType: z.enum(ProjectTypeValues).optional(),
  // --- Round 4 set 3 (contract §3.5) -----------------------------------
  // One admin-managed type, or any type of a group (by slug). An unknown key
  // or slug matches nothing (no error), so a stale phone is never locked
  // out; archived types and groups still filter.
  projectTypeKey: ProjectTypeKeyField.optional(),
  projectTypeGroup: ProjectTypeGroupSlugField.optional(),
  // Round 4 set 3: one project's open roles, for the talent Project page.
  // A narrowing of this feed, not a facet: a saved search never stores it.
  // An unknown, closed or hidden project gives an empty page, not a 404.
  projectId: z.string().trim().min(1).max(64).optional(),
  sort: z.enum(DiscoverSortValues).default("MATCH"),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

/** At most one of projectType | projectTypeKey | projectTypeGroup. */
export function refineOneProjectTypeFilter(
  d: {
    projectType?: unknown;
    projectTypeKey?: unknown;
    projectTypeGroup?: unknown;
  },
  ctx: z.RefinementCtx,
): void {
  const sent = [d.projectType, d.projectTypeKey, d.projectTypeGroup].filter(
    (value) => value !== undefined,
  );
  if (sent.length > 1) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["projectTypeKey"],
      message:
        "send at most one of projectType, projectTypeKey and projectTypeGroup",
    });
  }
}

/**
 * The feed (GET /v1/discover/roles). Talent search phase: category and
 * governorate are repeatable here (any of them; one value works as before),
 * and fitsMe keeps only the roles that do not clash with the reader's
 * profile. A saved search stores none of this: SavedSearchFilters picks the
 * single-value fields above.
 */
export const DiscoverRolesQuery = DiscoverRolesQueryFields.extend({
  category: repeatableQuery(TalentCategoryField, TalentCategoryValues.length),
  governorate: repeatableQuery(
    z.enum(EgyptGovernorates),
    EgyptGovernorates.length,
  ),
  // Only `true`. A role is kept unless it clashes with the talent: its
  // gender (the role-gender rule), the talent's playing age (or real age
  // when none is given) outside the role's age range, or their height or
  // weight outside the role's range. A blank on either side is no clash;
  // skills and dialects never hide a role. Ignored for a reader with no
  // talent profile.
  fitsMe: QueryTrue.optional(),
}).superRefine(refineOneProjectTypeFilter);
export type DiscoverRolesQuery = z.infer<typeof DiscoverRolesQuery>;

/**
 * Drafts (`GET /discover/saved`) takes pagination and nothing else.
 *
 * It deliberately does NOT reuse `DiscoverRolesQuery`. That schema carries
 * facets and `sort` (which defaults to `'MATCH'`), so the saved route used
 * to parse a sort value on every request and then throw it away — the API
 * advertising a capability the handler does not have. The mobile client
 * had already narrowed itself to `cursor | limit`; this is the server
 * agreeing.
 *
 * Drafts are ordered newest-save-first by design. Ranking them by MATCH
 * would fight the one ordering the feature promises, and faceting a
 * hand-curated list of a few dozen items is speculative.
 */
export const SavedRolesQuery = DiscoverRolesQueryFields.pick({
  cursor: true,
  limit: true,
});
export type SavedRolesQuery = z.infer<typeof SavedRolesQuery>;

// Producer trust signal embedded in every discovery card. Talent uses this
// to decide whether the casting call is from a verified studio worth
// applying to.
export const DiscoverRoleProducer = z.object({
  id: z.string(),
  companyName: z.string(),
  verified: z.boolean(),
  // Round 4 set 3: as on ProducerPublicView.
  accountGroup: z.enum(ProducerAccountGroupValues),
  accountTypeKey: z.string(),
  about: z.string().nullable(),
  socialLinks: z.array(SocialLink),
});
export type DiscoverRoleProducer = z.infer<typeof DiscoverRoleProducer>;

export const DiscoverRoleProject = z.object({
  id: z.string(),
  title: z.string(),
  // Deprecated scalar kept for set-2 builds: always the typeKey's legacyType.
  type: z.enum(ProjectTypeValues),
  // Round 4 set 3: the admin-managed project type's permanent key.
  typeKey: z.string(),
  city: z.string(),
  governorate: z.string(),
  // ON-SET Phase 9 — the producer's cover. Safe on a public feed because a
  // cover can only be set while the project is DRAFT or REJECTED, so every
  // project that reaches this list was approved by an admin with this exact
  // image in front of them.
  coverUrl: z.string().url().nullable(),
  shootStart: z.string().datetime().nullable(),
  shootEnd: z.string().datetime().nullable(),
  // Production round 1 — DAYS: the shoot is exactly shootDays (YYYY-MM-DD);
  // RANGE: every day in shootStart..shootEnd, shootDays [].
  shootMode: z.enum(ShootModeValues),
  shootDays: z.array(z.string()),
  // ON-SET Phase 7 — applications close at this instant. The client derives
  // the countdown itself rather than being handed a `daysLeft` integer: a
  // derived count is stale the moment the response is cached, and a feed
  // that renders "2 days left" from a five-minute-old payload is worse than
  // one that renders a date. Server-side enforcement is the auto-close cron,
  // not this field.
  applyDeadline: z.string().datetime().nullable(),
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
  // Production round 2 (decision 14) — the role's look ranges, null = open.
  heightMinCm: z.number().int().nullable(),
  heightMaxCm: z.number().int().nullable(),
  weightMinKg: z.number().int().nullable(),
  weightMaxKg: z.number().int().nullable(),
  // UX phase B3a: look and level criteria, null = any (optional keys).
  ...RoleCriteriaViewFields(),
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

  // --- ON-SET Phase 7 ---------------------------------------------------
  /**
   * Role fit for the requesting talent, 0–100. **Null is not zero** — it
   * means there is no score to show (the caller has no talent profile, or
   * no usable attributes). Clients render no chip for null rather than a
   * "0% match" that would read as a verdict.
   */
  matchPct: z.number().int().min(0).max(100).nullable(),
  savedByMe: z.boolean(),
  /**
   * Non-null only on the saved-drafts read. The live feed never returns
   * closed roles, but a saved role that closes must stay visible in the
   * talent's drafts — an item that silently disappears reads as data loss,
   * one struck through reads as information.
   */
  closedAt: z.string().datetime().nullable(),

  /**
   * @deprecated Calendar removed in round 4 set 2; always no-conflict; field
   * removed next release. Always null — see dto/conflict.ts.
   */
  conflict: z.null(),
});
export type DiscoverRoleView = z.infer<typeof DiscoverRoleView>;

export const DiscoverRolesResult = z.object({
  items: z.array(DiscoverRoleView),
  nextCursor: z.string().nullable(),
  /**
   * ON-SET Phase 7 — best-match ranks within a bounded candidate window
   * (DISCOVER_MATCH_CANDIDATE_LIMIT). True means the window filled and
   * older open roles exist that best-match never scored. The UI says so.
   * A cap the user cannot see reads as "you have seen everything".
   * Always false for sort=NEWEST, which paginates the whole table.
   */
  truncated: z.boolean(),
  /**
   * ON-SET Phase 7 — total saved roles, for the Drafts badge.
   *
   * **Null on the feed reads, a real count only on GET /discover/saved.**
   * Putting a COUNT(*) on every page of an infinite scroll to feed a badge
   * nobody looks at while scrolling would be a real query for a decorative
   * number. Null means "not computed here", which is the truth.
   */
  total: z.number().int().nonnegative().nullable(),
});
export type DiscoverRolesResult = z.infer<typeof DiscoverRolesResult>;
