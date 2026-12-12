import type { ProducerCompanyType } from "../dto/producer";
import type { ProducerEntityType } from "../enums/index";

// =============================================================================
// Producer account groups (round 4 set 2, owner decision 2026-12-12).
// -----------------------------------------------------------------------------
// A code list, not an admin-managed one. The wire value is the existing
// `companyType` (older builds send it), so `studio` reads "Production
// company". Array order is the picker order. `entityType` is the one the
// group verifies as (owner Q2): the server derives it from companyType and
// refuses an entityType that does not match.
// =============================================================================

export interface ProducerAccountGroupMeta {
  readonly value: ProducerCompanyType;
  readonly entityType: ProducerEntityType;
  readonly label: { readonly ar: string; readonly en: string };
}

export const PRODUCER_ACCOUNT_GROUPS: readonly ProducerAccountGroupMeta[] = [
  {
    value: "studio",
    entityType: "COMPANY",
    label: { ar: "شركة إنتاج", en: "Production company" },
  },
  {
    value: "brand",
    entityType: "COMPANY",
    label: { ar: "علامة تجارية", en: "Brand" },
  },
  {
    value: "agency",
    entityType: "COMPANY",
    label: { ar: "وكالة", en: "Agency" },
  },
  {
    value: "freelance",
    entityType: "INDIVIDUAL",
    label: { ar: "محترف مستقل", en: "Independent professional" },
  },
];

const GROUP_BY_VALUE: ReadonlyMap<string, ProducerAccountGroupMeta> = new Map(
  PRODUCER_ACCOUNT_GROUPS.map((group) => [group.value, group]),
);

export function producerAccountGroup(
  value: string,
): ProducerAccountGroupMeta | undefined {
  return GROUP_BY_VALUE.get(value);
}

/**
 * freelance → INDIVIDUAL; every other group → COMPANY. Anything outside the
 * four groups also answers COMPANY here (a default only: the server leaves
 * such a profile's entityType free).
 */
export function defaultEntityTypeFor(companyType: string): ProducerEntityType {
  return producerAccountGroup(companyType)?.entityType ?? "COMPANY";
}
