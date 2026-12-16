import { Injectable } from "@nestjs/common";

import type {
  CreateProjectTypeGroupInput,
  LocalizedLabelInput,
  ReorderProjectTypeTaxonomyInput,
  UpdateProjectTypeGroupInput,
} from "@shared";

import { NotFoundError } from "../../../common/errors/app-error";
import {
  ProjectTypeDuplicateError,
  ProjectTypeStaleOrderError,
} from "../../project-type-taxonomy/project-type.errors";
import { ProjectTypeTaxonomyService } from "../../project-type-taxonomy/project-type-taxonomy.service";
import { archivedAtFor } from "../skill-taxonomy/skill-taxonomy.change";
import {
  findDuplicateGroup,
  isSameChildSet,
  slugFromName,
  uniqueSlug,
} from "../skill-taxonomy/skill-taxonomy.rules";

import {
  projectTypeGroupSnapshot,
  PROJECT_TYPE_AUDIT_SUBJECTS,
  PROJECT_TYPE_GROUPS_SUBJECT_ID,
  type ProjectTypeChange,
} from "./project-type.change";
import {
  ORDERED_PROJECT_TYPE_TABLES,
  ProjectTypeWriteRepository,
  type ProjectTypeTx,
} from "./project-type-write.repository";

/**
 * Project type groups: create (slug from the English name, fixed forever),
 * rename, archive/restore, reorder. No delete (decision 3: archive instead).
 * Names and slugs follow the skills group rules.
 */
@Injectable()
export class ProjectTypeGroupAdminService {
  constructor(
    private readonly writer: ProjectTypeWriteRepository,
    private readonly taxonomy: ProjectTypeTaxonomyService,
  ) {}

  async create(input: CreateProjectTypeGroupInput): Promise<ProjectTypeChange> {
    const group = await this.writer.write(async (tx) => {
      const groups = await tx.projectTypeGroup.findMany({
        select: { id: true, slug: true, nameAr: true, nameEn: true },
      });
      assertGroupNameFree(input.name, groups);
      const slug = uniqueSlug(
        slugFromName(input.name.en),
        new Set(groups.map((g) => g.slug)),
      );
      return tx.projectTypeGroup.create({
        data: {
          slug,
          nameAr: input.name.ar,
          nameEn: input.name.en,
          position: await this.writer.nextGroupPosition(tx),
        },
      });
    });
    return this.change(group.id, null, projectTypeGroupSnapshot(group));
  }

  async update(
    groupId: string,
    input: UpdateProjectTypeGroupInput,
  ): Promise<ProjectTypeChange> {
    const { before, after } = await this.writer.write(async (tx) => {
      const current = await findProjectTypeGroup(tx, groupId);
      if (input.name) {
        const groups = await tx.projectTypeGroup.findMany({
          select: { id: true, nameAr: true, nameEn: true },
        });
        assertGroupNameFree(input.name, groups, groupId);
      }
      const updated = await tx.projectTypeGroup.update({
        where: { id: groupId },
        data: {
          ...(input.name && {
            nameAr: input.name.ar,
            nameEn: input.name.en,
          }),
          archivedAt: archivedAtFor(
            input.archived,
            current.archivedAt,
            new Date(),
          ),
        },
      });
      return { before: current, after: updated };
    });
    return this.change(
      groupId,
      projectTypeGroupSnapshot(before),
      projectTypeGroupSnapshot(after),
    );
  }

  async reorder(
    input: ReorderProjectTypeTaxonomyInput,
  ): Promise<ProjectTypeChange> {
    const before = await this.writer.write(async (tx) => {
      const current = await tx.projectTypeGroup.findMany({
        select: { id: true },
        orderBy: [{ position: "asc" }, { id: "asc" }],
      });
      const currentIds = current.map((g) => g.id);
      assertSameProjectTypeChildren(input.ids, currentIds);
      await this.writer.applyOrder(
        tx,
        ORDERED_PROJECT_TYPE_TABLES.GROUP,
        input.ids,
      );
      return currentIds;
    });
    return {
      taxonomy: await this.taxonomy.view(),
      subjectType: PROJECT_TYPE_AUDIT_SUBJECTS.TAXONOMY,
      subjectId: PROJECT_TYPE_GROUPS_SUBJECT_ID,
      params: { before, after: input.ids },
    };
  }

  private async change(
    groupId: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown>,
  ): Promise<ProjectTypeChange> {
    return {
      taxonomy: await this.taxonomy.view(),
      subjectType: PROJECT_TYPE_AUDIT_SUBJECTS.GROUP,
      subjectId: groupId,
      params: { before, after },
    };
  }
}

export async function findProjectTypeGroup(tx: ProjectTypeTx, groupId: string) {
  const group = await tx.projectTypeGroup.findUnique({
    where: { id: groupId },
  });
  if (!group) throw new NotFoundError("Project type group not found");
  return group;
}

function assertGroupNameFree(
  name: LocalizedLabelInput,
  groups: Parameters<typeof findDuplicateGroup>[1],
  excludeId?: string,
): void {
  const existingGroupId = findDuplicateGroup(name, groups, excludeId);
  if (existingGroupId) {
    throw new ProjectTypeDuplicateError(
      "A group with this name already exists",
      undefined,
      { existingGroupId },
    );
  }
}

/** Shared by both reorder routes. */
export function assertSameProjectTypeChildren(
  ids: readonly string[],
  currentIds: readonly string[],
): void {
  if (!isSameChildSet(ids, currentIds)) {
    throw new ProjectTypeStaleOrderError(
      "Order is out of date",
      "The list must name exactly the current items; reload and try again.",
      { expected: currentIds.length, received: ids.length },
    );
  }
}
