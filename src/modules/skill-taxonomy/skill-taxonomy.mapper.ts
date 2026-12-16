import {
  SKILL_LEVEL_SCALES,
  type LocalizedLabelView,
  type SkillGroupView,
  type SkillItemView,
  type SkillSectionView,
  type SkillTaxonomyView,
} from "@shared";
import type { Skill, SkillSection } from "@prisma/client";

import type { SkillGroupTreeRow } from "./skill-taxonomy.repository";

export function toSkillItemView(skill: Skill): SkillItemView {
  return {
    id: skill.id,
    value: skill.value,
    label: { ar: skill.labelAr, en: skill.labelEn },
    warn: skill.warn,
    hideForKids: skill.hideForKids,
    archived: skill.archivedAt !== null,
  };
}

/** Untitled unless both languages are present. */
export function sectionTitle(
  section: Pick<SkillSection, "titleAr" | "titleEn">,
): LocalizedLabelView | null {
  return section.titleAr !== null && section.titleEn !== null
    ? { ar: section.titleAr, en: section.titleEn }
    : null;
}

function toSectionView(
  section: SkillGroupTreeRow["sections"][number],
): SkillSectionView {
  return {
    id: section.id,
    title: sectionTitle(section),
    levels: section.levels,
    skills: section.skills.map(toSkillItemView),
  };
}

function toGroupView(group: SkillGroupTreeRow): SkillGroupView {
  return {
    id: group.id,
    slug: group.slug,
    icon: group.icon,
    name: { ar: group.nameAr, en: group.nameEn },
    audience: group.audience,
    archived: group.archivedAt !== null,
    sections: group.sections.map(toSectionView),
  };
}

/**
 * Rows arrive in display order (see SKILL_TAXONOMY_TREE). `levelScales` is
 * static code data, served with every tree.
 */
export function toSkillTaxonomyView(
  revision: number,
  groups: readonly SkillGroupTreeRow[],
): SkillTaxonomyView {
  return {
    revision,
    groups: groups.map(toGroupView),
    levelScales: [...SKILL_LEVEL_SCALES],
  };
}
