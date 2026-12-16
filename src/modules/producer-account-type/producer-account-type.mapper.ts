import type { ProducerAccountType } from "@prisma/client";

import {
  PRODUCER_ACCOUNT_GROUPS,
  type ProducerAccountTypeItemView,
  type ProducerAccountTypeTaxonomyView,
} from "@shared";

export function toProducerAccountTypeItemView(
  type: ProducerAccountType,
): ProducerAccountTypeItemView {
  return {
    id: type.id,
    key: type.key,
    label: { ar: type.labelAr, en: type.labelEn },
    archived: type.archivedAt !== null,
  };
}

/**
 * Every group, always, in display order (PRODUCER_ACCOUNT_GROUPS); its name
 * and entityType come from that code list. `types` arrive in sibling order
 * (PRODUCER_ACCOUNT_TYPE_ORDER) and keep it within each group.
 */
export function toProducerAccountTypeTaxonomyView(
  revision: number,
  types: readonly ProducerAccountType[],
): ProducerAccountTypeTaxonomyView {
  return {
    revision,
    groups: PRODUCER_ACCOUNT_GROUPS.map((meta) => ({
      group: meta.group,
      name: { ar: meta.label.ar, en: meta.label.en },
      entityType: meta.entityType,
      types: types
        .filter((type) => type.group === meta.group)
        .map(toProducerAccountTypeItemView),
    })),
  };
}
