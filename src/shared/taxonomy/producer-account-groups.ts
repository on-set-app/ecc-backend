import type { ProducerCompanyType } from "../dto/producer";
import type { ProducerAccountGroup, ProducerEntityType } from "../enums/index";

// =============================================================================
// Producer account groups (round 4 set 2, owner decision 2026-12-12).
// -----------------------------------------------------------------------------
// A code list, not an admin-managed one. Set 2's wire value is the existing
// `companyType` (older builds send it), so `studio` reads "Production
// company". Array order is the picker order. `entityType` is the one the
// group verifies as (owner Q2): the server derives it and refuses an
// entityType that does not match.
//
// Round 4 set 3: each group also has a name (`group`, what new builds send as
// `accountGroup`) and a default account type. The types inside a group are
// admin-managed (taxonomy/producer-account-types); the group decides
// companyType and entityType, never the type. This table is the one place
// that maps group ↔ companyType ↔ entityType ↔ default type.
// =============================================================================

/**
 * Default account type per group: what existing rows were given, what a
 * set-2 build's producers get, and what `accountGroup` without
 * `accountTypeKey` means. Seeded by the set-3 migration.
 */
export const PRODUCER_ACCOUNT_DEFAULT_TYPE_KEYS = {
  PRODUCTION_COMPANY: "MEDIA_PRODUCTION_HOUSE",
  AGENCY: "ADVERTISING_AGENCY",
  INDEPENDENT: "PRODUCER",
  BRAND: "BRAND",
} as const satisfies Record<ProducerAccountGroup, string>;

export interface ProducerAccountGroupMeta {
  /** The companyType set-2 builds send and read. */
  readonly value: ProducerCompanyType;
  /** Round 4 set 3: the group's name on the wire (`accountGroup`). */
  readonly group: ProducerAccountGroup;
  readonly entityType: ProducerEntityType;
  /** Round 4 set 3: see PRODUCER_ACCOUNT_DEFAULT_TYPE_KEYS. */
  readonly defaultTypeKey: string;
  readonly label: { readonly ar: string; readonly en: string };
}

export const PRODUCER_ACCOUNT_GROUPS: readonly ProducerAccountGroupMeta[] = [
  {
    value: "studio",
    group: "PRODUCTION_COMPANY",
    entityType: "COMPANY",
    defaultTypeKey: PRODUCER_ACCOUNT_DEFAULT_TYPE_KEYS.PRODUCTION_COMPANY,
    label: { ar: "شركة إنتاج", en: "Production company" },
  },
  {
    value: "brand",
    group: "BRAND",
    entityType: "COMPANY",
    defaultTypeKey: PRODUCER_ACCOUNT_DEFAULT_TYPE_KEYS.BRAND,
    label: { ar: "علامة تجارية", en: "Brand" },
  },
  {
    value: "agency",
    group: "AGENCY",
    entityType: "COMPANY",
    defaultTypeKey: PRODUCER_ACCOUNT_DEFAULT_TYPE_KEYS.AGENCY,
    label: { ar: "وكالة", en: "Agency" },
  },
  {
    value: "freelance",
    group: "INDEPENDENT",
    entityType: "INDIVIDUAL",
    defaultTypeKey: PRODUCER_ACCOUNT_DEFAULT_TYPE_KEYS.INDEPENDENT,
    label: { ar: "محترف مستقل", en: "Independent professional" },
  },
];

const GROUP_BY_VALUE: ReadonlyMap<string, ProducerAccountGroupMeta> = new Map(
  PRODUCER_ACCOUNT_GROUPS.map((group) => [group.value, group]),
);

const GROUP_BY_NAME: ReadonlyMap<string, ProducerAccountGroupMeta> = new Map(
  PRODUCER_ACCOUNT_GROUPS.map((group) => [group.group, group]),
);

/** The group a companyType names, if it is one of the four. */
export function producerAccountGroup(
  value: string,
): ProducerAccountGroupMeta | undefined {
  return GROUP_BY_VALUE.get(value);
}

/** Round 4 set 3: the table row for a group (every group has one). */
export function producerAccountGroupMeta(
  group: ProducerAccountGroup,
): ProducerAccountGroupMeta {
  const meta = GROUP_BY_NAME.get(group);
  if (!meta) throw new Error(`Unknown producer account group ${group}`);
  return meta;
}

/** Round 4 set 3: the group a companyType belongs to, if it is one of the four. */
export function producerAccountGroupOfCompanyType(
  companyType: string,
): ProducerAccountGroup | undefined {
  return GROUP_BY_VALUE.get(companyType)?.group;
}

/**
 * freelance → INDIVIDUAL; every other group → COMPANY. Anything outside the
 * four groups also answers COMPANY here (a default only).
 */
export function defaultEntityTypeFor(companyType: string): ProducerEntityType {
  return producerAccountGroup(companyType)?.entityType ?? "COMPANY";
}
