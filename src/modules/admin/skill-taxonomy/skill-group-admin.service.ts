import { Injectable } from "@nestjs/common";

import type {
  CreateSkillGroupInput,
  LocalizedLabelInput,
  ReorderSkillTaxonomyInput,
  UpdateSkillGroupInput,
} from "@shared";

import { NotFoundError } from "../../../common/errors/app-error";
import {
  SkillTaxonomyDuplicateError,
  SkillTaxonomyNotEmptyError,
  SkillTaxonomyStaleOrderError,
} from "../../../common/errors/domain-errors";
import { SkillTaxonomyService } from "../../skill-taxonomy/skill-taxonomy.service";

import {
  archivedAtFor,
  groupSnapshot,
  SKILL_TAXONOMY_AUDIT_SUBJECTS,
  SKILL_TAXONOMY_GROUPS_SUBJECT_ID,
  type SkillTaxonomyChange,
} from "./skill-taxonomy.change";
import {
  findDuplicateGroup,
  isSameChildSet,
  slugFromName,
  uniqueSlug,
} from "./skill-taxonomy.rules";
import {
  ORDERED_TAXONOMY_TABLES,
  SkillTaxonomyWriteRepository,
  type TaxonomyTx,
} from "./skill-taxonomy-write.repository";

/** Groups: create (slug from the English name, fixed forever), edit, archive, delete when skill-less, reorder. */
@Injectable()
export class SkillGroupAdminService {
  constructor(
    private readonly writer: SkillTaxonomyWriteRepository,
    private readonly taxonomy: SkillTaxonomyService,
  ) {}

  async create(input: CreateSkillGroupInput): Promise<SkillTaxonomyChange> {
    const group = await this.writer.write(async (tx) => {
      const groups = await tx.skillGroup.findMany({
        select: { id: true, slug: true, nameAr: true, nameEn: true },
      });
      assertGroupNameFree(input.name, groups);
      const slug = uniqueSlug(
        slugFromName(input.name.en),
        new Set(groups.map((g) => g.slug)),
      );
      return tx.skillGroup.create({
        data: {
          slug,
          icon: input.icon,
          nameAr: input.name.ar,
          nameEn: input.name.en,
          audience: input.audience,
          position: await this.writer.nextGroupPosition(tx),
        },
      });
    });
    return this.change(group.id, null, groupSnapshot(group));
  }

  async update(
    groupId: string,
    input: UpdateSkillGroupInput,
  ): Promise<SkillTaxonomyChange> {
    const { before, after } = await this.writer.write(async (tx) => {
      const current = await findGroup(tx, groupId);
      if (input.name) {
        const groups = await tx.skillGroup.findMany({
          select: { id: true, nameAr: true, nameEn: true },
        });
        assertGroupNameFree(input.name, groups, groupId);
      }
      const updated = await tx.skillGroup.update({
        where: { id: groupId },
        data: {
          ...(input.name && {
            nameAr: input.name.ar,
            nameEn: input.name.en,
          }),
          ...(input.icon !== undefined && { icon: input.icon }),
          ...(input.audience !== undefined && { audience: input.audience }),
          archivedAt: archivedAtFor(
            input.archived,
            current.archivedAt,
            new Date(),
          ),
        },
      });
      return { before: current, after: updated };
    });
    return this.change(groupId, groupSnapshot(before), groupSnapshot(after));
  }

  /** Only a group without skills (archived ones count); its empty sections go with it. */
  async remove(groupId: string): Promise<SkillTaxonomyChange> {
    const group = await this.writer.write(async (tx) => {
      const current = await findGroup(tx, groupId);
      const skills = await tx.skill.count({
        where: { section: { groupId } },
      });
      if (skills > 0) {
        throw new SkillTaxonomyNotEmptyError(
          "Group still has skills",
          "Move, delete or archive its skills first, or archive the group.",
          { skills },
        );
      }
      await tx.skillSection.deleteMany({ where: { groupId } });
      await tx.skillGroup.delete({ where: { id: groupId } });
      return current;
    });
    return this.change(groupId, groupSnapshot(group), null);
  }

  async reorder(
    input: ReorderSkillTaxonomyInput,
  ): Promise<SkillTaxonomyChange> {
    const before = await this.writer.write(async (tx) => {
      const current = await tx.skillGroup.findMany({
        select: { id: true },
        orderBy: [{ position: "asc" }, { id: "asc" }],
      });
      const currentIds = current.map((g) => g.id);
      assertSameChildren(input.ids, currentIds);
      await this.writer.applyOrder(
        tx,
        ORDERED_TAXONOMY_TABLES.GROUP,
        input.ids,
      );
      return currentIds;
    });
    return {
      taxonomy: await this.taxonomy.view(),
      subjectType: SKILL_TAXONOMY_AUDIT_SUBJECTS.TAXONOMY,
      subjectId: SKILL_TAXONOMY_GROUPS_SUBJECT_ID,
      params: { before, after: input.ids },
    };
  }

  private async change(
    groupId: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null,
  ): Promise<SkillTaxonomyChange> {
    return {
      taxonomy: await this.taxonomy.view(),
      subjectType: SKILL_TAXONOMY_AUDIT_SUBJECTS.GROUP,
      subjectId: groupId,
      params: { before, after },
    };
  }
}

async function findGroup(tx: TaxonomyTx, groupId: string) {
  const group = await tx.skillGroup.findUnique({ where: { id: groupId } });
  if (!group) throw new NotFoundError("Skill group not found");
  return group;
}

function assertGroupNameFree(
  name: LocalizedLabelInput,
  groups: Parameters<typeof findDuplicateGroup>[1],
  excludeId?: string,
): void {
  const existingGroupId = findDuplicateGroup(name, groups, excludeId);
  if (existingGroupId) {
    throw new SkillTaxonomyDuplicateError(
      "A group with this name already exists",
      undefined,
      { existingGroupId },
    );
  }
}

/** Shared by every reorder route. */
export function assertSameChildren(
  ids: readonly string[],
  currentIds: readonly string[],
): void {
  if (!isSameChildSet(ids, currentIds)) {
    throw new SkillTaxonomyStaleOrderError(
      "Order is out of date",
      "The list must name exactly the current items; reload and try again.",
      { expected: currentIds.length, received: ids.length },
    );
  }
}
