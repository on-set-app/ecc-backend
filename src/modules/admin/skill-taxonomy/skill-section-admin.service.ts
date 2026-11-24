import { Injectable } from "@nestjs/common";
import type { SkillSection } from "@prisma/client";

import type {
  CreateSkillSectionInput,
  ReorderSkillTaxonomyInput,
  UpdateSkillSectionInput,
} from "@shared";

import { NotFoundError } from "../../../common/errors/app-error";
import { SkillTaxonomyNotEmptyError } from "../../../common/errors/domain-errors";
import { SkillTaxonomyService } from "../../skill-taxonomy/skill-taxonomy.service";

import { assertSameChildren } from "./skill-group-admin.service";
import {
  sectionSnapshot,
  SKILL_TAXONOMY_AUDIT_SUBJECTS,
  type SkillTaxonomyChange,
} from "./skill-taxonomy.change";
import { allowedLevels } from "./skill-taxonomy.rules";
import {
  ORDERED_TAXONOMY_TABLES,
  SkillTaxonomyWriteRepository,
  type TaxonomyTx,
} from "./skill-taxonomy-write.repository";

/**
 * Sections: create, retitle, change level scale (stripping stored levels
 * that leave the scale), delete when empty, reorder within a group.
 */
@Injectable()
export class SkillSectionAdminService {
  constructor(
    private readonly writer: SkillTaxonomyWriteRepository,
    private readonly taxonomy: SkillTaxonomyService,
  ) {}

  async create(
    groupId: string,
    input: CreateSkillSectionInput,
  ): Promise<SkillTaxonomyChange> {
    const section = await this.writer.write(async (tx) => {
      await findGroup(tx, groupId);
      return tx.skillSection.create({
        data: {
          groupId,
          titleAr: input.title?.ar ?? null,
          titleEn: input.title?.en ?? null,
          levels: input.levels,
          position: await this.writer.nextSectionPosition(tx, groupId),
        },
      });
    });
    return this.change(section.id, {
      before: null,
      after: sectionSnapshot(section),
    });
  }

  async update(
    sectionId: string,
    input: UpdateSkillSectionInput,
  ): Promise<SkillTaxonomyChange> {
    const { before, after, levelsStripped } = await this.writer.write(
      async (tx) => {
        const current = await findSection(tx, sectionId);
        const updated = await tx.skillSection.update({
          where: { id: sectionId },
          data: {
            ...(input.title !== undefined && {
              titleAr: input.title?.ar ?? null,
              titleEn: input.title?.en ?? null,
            }),
            ...(input.levels !== undefined && { levels: input.levels }),
          },
        });
        const stripped = await this.stripIfScaleChanged(tx, current, updated);
        return { before: current, after: updated, levelsStripped: stripped };
      },
    );
    return this.change(sectionId, {
      before: sectionSnapshot(before),
      after: sectionSnapshot(after),
      levelsStripped,
    });
  }

  async remove(sectionId: string): Promise<SkillTaxonomyChange> {
    const section = await this.writer.write(async (tx) => {
      const current = await findSection(tx, sectionId);
      const skills = await tx.skill.count({ where: { sectionId } });
      if (skills > 0) {
        throw new SkillTaxonomyNotEmptyError(
          "Section still has skills",
          "Move or delete its skills first.",
          { skills },
        );
      }
      await tx.skillSection.delete({ where: { id: sectionId } });
      return current;
    });
    return this.change(sectionId, {
      before: sectionSnapshot(section),
      after: null,
    });
  }

  async reorder(
    groupId: string,
    input: ReorderSkillTaxonomyInput,
  ): Promise<SkillTaxonomyChange> {
    const before = await this.writer.write(async (tx) => {
      await findGroup(tx, groupId);
      const current = await tx.skillSection.findMany({
        where: { groupId },
        select: { id: true },
        orderBy: [{ position: "asc" }, { id: "asc" }],
      });
      const currentIds = current.map((s) => s.id);
      assertSameChildren(input.ids, currentIds);
      await this.writer.applyOrder(
        tx,
        ORDERED_TAXONOMY_TABLES.SECTION,
        input.ids,
      );
      return currentIds;
    });
    return {
      taxonomy: await this.taxonomy.view(),
      subjectType: SKILL_TAXONOMY_AUDIT_SUBJECTS.GROUP,
      subjectId: groupId,
      params: { before, after: input.ids },
    };
  }

  /** A new scale invalidates stored levels of every skill in the section. */
  private async stripIfScaleChanged(
    tx: TaxonomyTx,
    before: SkillSection,
    after: SkillSection,
  ): Promise<number> {
    if (before.levels === after.levels) return 0;
    const skills = await tx.skill.findMany({
      where: { sectionId: after.id },
      select: { value: true },
    });
    return this.writer.stripLevels(
      tx,
      skills.map((s) => s.value),
      allowedLevels(after.levels),
    );
  }

  private async change(
    sectionId: string,
    params: Record<string, unknown>,
  ): Promise<SkillTaxonomyChange> {
    return {
      taxonomy: await this.taxonomy.view(),
      subjectType: SKILL_TAXONOMY_AUDIT_SUBJECTS.SECTION,
      subjectId: sectionId,
      params,
    };
  }
}

async function findGroup(tx: TaxonomyTx, groupId: string): Promise<void> {
  const group = await tx.skillGroup.findUnique({
    where: { id: groupId },
    select: { id: true },
  });
  if (!group) throw new NotFoundError("Skill group not found");
}

export async function findSection(
  tx: TaxonomyTx,
  sectionId: string,
): Promise<SkillSection> {
  const section = await tx.skillSection.findUnique({
    where: { id: sectionId },
  });
  if (!section) throw new NotFoundError("Skill section not found");
  return section;
}
