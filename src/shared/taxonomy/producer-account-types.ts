import { z } from "zod";

import {
  ProducerAccountGroupValues,
  ProducerEntityTypeValues,
  type ProducerAccountGroup,
} from "../enums/index";
import {
  PRODUCER_ACCOUNT_DEFAULT_TYPE_KEYS,
  PRODUCER_ACCOUNT_GROUPS,
} from "./producer-account-groups";
import { LocalizedLabelInput, LocalizedLabelView } from "./skill-taxonomy";

// =============================================================================
// Admin-managed producer account types (round 4 set 3, decision 3).
// -----------------------------------------------------------------------------
// The four groups are a fixed code list (PRODUCER_ACCOUNT_GROUPS: they decide
// entityType and the legacy companyType). The types inside them live in the
// database, are edited from the admin and read by every client from
// GET /v1/taxonomy/producer-account-types — the same mechanism as the skills
// taxonomy: a revision bumped by every change, ETag / 304, archived types kept
// in the read (flagged) so a stored key still renders.
//
// Storage rule: ProducerProfile.accountTypeKey stores a type's `key`. Keys are
// UPPER_SNAKE, generated from the English label when the type is created, and
// never change; admins edit labels only. A type never moves between groups.
// When a live type already holds the generated key (a different label that
// folds to it: "Post-production" / "Post production"), the new type gets
// KEY_2, KEY_3, … instead.
//
// `PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED` is the frozen first version (revision
// 0): the migration inserted exactly this and the mobile app bundles it as its
// first-launch/offline copy. Never edit it to change the live list.
// =============================================================================

export const PRODUCER_ACCOUNT_TYPE_KEY_MAX_LENGTH = 64;
/** Upper bound for a reorder list (one group's types). */
export const PRODUCER_ACCOUNT_TYPE_REORDER_MAX = 200;
const ID_MAX_LENGTH = 64;

// -----------------------------------------------------------------------------
// Public read — GET /v1/taxonomy/producer-account-types
// Response header ETag: "producer-account-types-r<revision>"; send
// If-None-Match to get 304. Cache-Control: no-cache (as for skills).
// -----------------------------------------------------------------------------

export const ProducerAccountTypeItemView = z.object({
  id: z.string(),
  /** Permanent stored key (what ProducerProfile.accountTypeKey holds). */
  key: z.string(),
  label: LocalizedLabelView,
  archived: z.boolean(),
});
export type ProducerAccountTypeItemView = z.infer<
  typeof ProducerAccountTypeItemView
>;

export const ProducerAccountTypeGroupView = z.object({
  group: z.enum(ProducerAccountGroupValues),
  name: LocalizedLabelView,
  /** INDEPENDENT → INDIVIDUAL, the other three → COMPANY. */
  entityType: z.enum(ProducerEntityTypeValues),
  /** Display order; archived types included and flagged. */
  types: z.array(ProducerAccountTypeItemView),
});
export type ProducerAccountTypeGroupView = z.infer<
  typeof ProducerAccountTypeGroupView
>;

export const ProducerAccountTypeTaxonomyView = z.object({
  /** Bumped by every admin change. 0 = the bundled seed, never served. */
  revision: z.number().int().nonnegative(),
  /** Always all four groups, in display order. */
  groups: z.array(ProducerAccountTypeGroupView),
});
export type ProducerAccountTypeTaxonomyView = z.infer<
  typeof ProducerAccountTypeTaxonomyView
>;

export function producerAccountTypesEtag(revision: number): string {
  return `"producer-account-types-r${revision}"`;
}

// -----------------------------------------------------------------------------
// Admin — /v1/admin/producer-account-types/**
// Every mutation responds with the full, fresh ProducerAccountTypeTaxonomyView
// (archived types included) and bumps the revision in the same transaction.
// A no-op (a PATCH to the same labels / archived state, a reorder to the same
// order) answers 200 with the list as it is: no bump, no audit row.
//
//   GET   /v1/admin/producer-account-types                           → view
//   GET   /v1/admin/producer-account-types/usage                     → ProducerAccountTypeUsageResponse
//   POST  /v1/admin/producer-account-types/types                     CreateProducerAccountTypeInput
//   PATCH /v1/admin/producer-account-types/types/:typeId             UpdateProducerAccountTypeInput
//   PUT   /v1/admin/producer-account-types/groups/:group/types-order ReorderProducerAccountTypesInput
//
// No DELETE (archive instead) and no group CRUD (groups are a code list).
// Errors: 404 NOT_FOUND (type id, or a group that is not one of the four);
// 409 PRODUCER_ACCOUNT_TYPE_DUPLICATE (params.existingTypeId: a label matches
// a live type's, or an ARCHIVED type holds the key the English label gives —
// restore it instead; a live holder gets a numbered key, no 409); 409
// PRODUCER_ACCOUNT_TYPE_STALE_ORDER (ids are not exactly the group's types);
// 400 VALIDATION_FAILED.
// -----------------------------------------------------------------------------

/**
 * The permanent key for a new type: its English label, accents dropped,
 * upper-cased, every run of other characters one underscore
 * ("Casting & Talent agency" → "CASTING_TALENT_AGENCY"). Empty when the label
 * has no ascii letter or digit (the create input refuses that).
 */
export function producerAccountTypeKeyFromLabel(labelEn: string): string {
  return labelEn
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+/, "")
    .slice(0, PRODUCER_ACCOUNT_TYPE_KEY_MAX_LENGTH)
    .replace(/_+$/, "");
}

const NEEDS_KEY = {
  message: "the English label needs a Latin letter or digit (it makes the key)",
  path: ["en"],
};

export const CreateProducerAccountTypeInput = z.object({
  group: z.enum(ProducerAccountGroupValues),
  label: LocalizedLabelInput.refine(
    (label) => producerAccountTypeKeyFromLabel(label.en).length > 0,
    NEEDS_KEY,
  ),
});
export type CreateProducerAccountTypeInput = z.infer<
  typeof CreateProducerAccountTypeInput
>;

/** The key never changes with the label; a type never changes group. */
export const UpdateProducerAccountTypeInput = z
  .object({
    label: LocalizedLabelInput.optional(),
    archived: z.boolean().optional(),
  })
  .strict()
  .refine(
    (value) => value.label !== undefined || value.archived !== undefined,
    { message: "provide at least one field to change" },
  );
export type UpdateProducerAccountTypeInput = z.infer<
  typeof UpdateProducerAccountTypeInput
>;

export const ReorderProducerAccountTypesInput = z.object({
  ids: z
    .array(z.string().trim().min(1).max(ID_MAX_LENGTH))
    .min(1)
    .max(PRODUCER_ACCOUNT_TYPE_REORDER_MAX)
    .refine((ids) => new Set(ids).size === ids.length, {
      message: "ids must be unique",
    }),
});
export type ReorderProducerAccountTypesInput = z.infer<
  typeof ReorderProducerAccountTypesInput
>;

export const ProducerAccountTypeUsageCounts = z.object({
  /** Producer profiles (not deleted) that hold the type. */
  producers: z.number().int().nonnegative(),
});
export type ProducerAccountTypeUsageCounts = z.infer<
  typeof ProducerAccountTypeUsageCounts
>;

export const ProducerAccountTypeUsageResponse = z.object({
  /** Keyed by type id; types nobody holds are omitted (read as zeros). */
  byTypeId: z.record(z.string(), ProducerAccountTypeUsageCounts),
});
export type ProducerAccountTypeUsageResponse = z.infer<
  typeof ProducerAccountTypeUsageResponse
>;

// -----------------------------------------------------------------------------
// Pure helpers (clients and the backend validators use these).
// -----------------------------------------------------------------------------

export interface ProducerAccountTypeIndexEntry {
  readonly id: string;
  readonly key: string;
  readonly group: ProducerAccountGroup;
  readonly archived: boolean;
}

/** key → entry, archived types included. */
export function buildProducerAccountTypeIndex(
  view: ProducerAccountTypeTaxonomyView,
): Map<string, ProducerAccountTypeIndexEntry> {
  const index = new Map<string, ProducerAccountTypeIndexEntry>();
  for (const group of view.groups) {
    for (const type of group.types) {
      index.set(type.key, {
        id: type.id,
        key: type.key,
        group: group.group,
        archived: type.archived,
      });
    }
  }
  return index;
}

/** A group's types a picker may offer (archived ones hidden). */
export function pickableProducerAccountTypes(
  view: ProducerAccountTypeTaxonomyView,
  group: ProducerAccountGroup,
): ProducerAccountTypeItemView[] {
  const found = view.groups.find((g) => g.group === group);
  return found ? found.types.filter((type) => !type.archived) : [];
}

// -----------------------------------------------------------------------------
// Frozen seed (revision 0). Only each group's default type for now; the rest
// of the owner's 29 types arrive with the content.
// -----------------------------------------------------------------------------

const SEED_TYPES: Readonly<
  Record<ProducerAccountGroup, readonly ProducerAccountTypeItemView[]>
> = {
  PRODUCTION_COMPANY: [
    {
      id: "pat_media_production_house",
      key: PRODUCER_ACCOUNT_DEFAULT_TYPE_KEYS.PRODUCTION_COMPANY,
      label: { ar: "شركة إنتاج فني", en: "Media Production House" },
      archived: false,
    },
  ],
  AGENCY: [
    {
      id: "pat_advertising_agency",
      key: PRODUCER_ACCOUNT_DEFAULT_TYPE_KEYS.AGENCY,
      label: { ar: "وكالة إعلانات", en: "Advertising Agency" },
      archived: false,
    },
  ],
  INDEPENDENT: [
    {
      id: "pat_producer",
      key: PRODUCER_ACCOUNT_DEFAULT_TYPE_KEYS.INDEPENDENT,
      label: { ar: "منتج", en: "Producer" },
      archived: false,
    },
  ],
  BRAND: [
    {
      id: "pat_brand",
      key: PRODUCER_ACCOUNT_DEFAULT_TYPE_KEYS.BRAND,
      label: { ar: "براند", en: "Brand" },
      archived: false,
    },
  ],
};

export const PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED: ProducerAccountTypeTaxonomyView =
  {
    revision: 0,
    groups: PRODUCER_ACCOUNT_GROUPS.map((meta) => ({
      group: meta.group,
      name: { ar: meta.label.ar, en: meta.label.en },
      entityType: meta.entityType,
      types: SEED_TYPES[meta.group].map((type) => ({
        ...type,
        label: { ...type.label },
      })),
    })),
  };
