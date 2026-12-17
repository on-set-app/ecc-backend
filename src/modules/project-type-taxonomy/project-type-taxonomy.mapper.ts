import type {
  ProjectTypeGroupView,
  ProjectTypeItemView,
  ProjectTypeTaxonomyView,
} from "@shared";
import type { ProjectTypeEntry } from "@prisma/client";

import type { ProjectTypeGroupTreeRow } from "./project-type-taxonomy.repository";

export function toProjectTypeItemView(
  entry: ProjectTypeEntry,
): ProjectTypeItemView {
  return {
    id: entry.id,
    key: entry.key,
    label: { ar: entry.labelAr, en: entry.labelEn },
    archived: entry.archivedAt !== null,
    legacyType: entry.legacyType,
  };
}

function toGroupView(group: ProjectTypeGroupTreeRow): ProjectTypeGroupView {
  return {
    id: group.id,
    slug: group.slug,
    name: { ar: group.nameAr, en: group.nameEn },
    archived: group.archivedAt !== null,
    types: group.types.map(toProjectTypeItemView),
  };
}

/** Rows arrive in display order (see PROJECT_TYPE_TAXONOMY_TREE). */
export function toProjectTypeTaxonomyView(
  revision: number,
  groups: readonly ProjectTypeGroupTreeRow[],
): ProjectTypeTaxonomyView {
  return { revision, groups: groups.map(toGroupView) };
}
