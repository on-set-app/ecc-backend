import { Injectable } from "@nestjs/common";
import type { ProjectTypeEntry } from "@prisma/client";

import {
  LEGACY_PROJECT_TYPE_MAP,
  type CreateProjectTypeInput,
  type LocalizedLabelInput,
  type ProjectType,
  type ProjectTypeUsageResponse,
  type ReorderProjectTypeTaxonomyInput,
  type UpdateProjectTypeInput,
} from "@shared";

import {
  NotFoundError,
  ValidationError,
} from "../../../common/errors/app-error";
import { PrismaService } from "../../../infra/prisma/prisma.service";
import { ProjectTypeDuplicateError } from "../../project-type-taxonomy/project-type.errors";
import { ProjectTypeTaxonomyService } from "../../project-type-taxonomy/project-type-taxonomy.service";
import { archivedAtFor } from "../skill-taxonomy/skill-taxonomy.change";

import {
  projectTypeSnapshot,
  PROJECT_TYPE_AUDIT_SUBJECTS,
  type ProjectTypeChange,
} from "./project-type.change";
import {
  assertSameProjectTypeChildren,
  findProjectTypeGroup,
} from "./project-type-group-admin.service";
import {
  findDuplicateType,
  legacyValueOwnedBy,
  newProjectTypeKey,
} from "./project-type.rules";
import {
  NO_PROJECT_TYPE_USAGE,
  ORDERED_PROJECT_TYPE_TABLES,
  ProjectTypeWriteRepository,
  type ProjectTypeTx,
} from "./project-type-write.repository";

const TYPE_LABEL_COLUMNS = {
  id: true,
  key: true,
  labelAr: true,
  labelEn: true,
  archivedAt: true,
} as const;

/**
 * Project types: create (key = the English label in UPPER_SNAKE, permanent),
 * relabel, archive/restore, move between groups, change the legacy value,
 * reorder, and usage counts. No delete (decision 3: archive instead).
 */
@Injectable()
export class ProjectTypeAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly writer: ProjectTypeWriteRepository,
    private readonly taxonomy: ProjectTypeTaxonomyService,
  ) {}

  async create(
    groupId: string,
    input: CreateProjectTypeInput,
  ): Promise<ProjectTypeChange> {
    const type = await this.writer.write(async (tx) => {
      await findProjectTypeGroup(tx, groupId);
      const types = await tx.projectTypeEntry.findMany({
        select: TYPE_LABEL_COLUMNS,
      });
      assertTypeFree(input.label, types);
      const choice = newProjectTypeKey(input.label.en, types);
      if ("archivedTypeId" in choice) {
        throw duplicateType(choice.archivedTypeId);
      }
      const { key } = choice;
      return tx.projectTypeEntry.create({
        data: {
          key,
          labelAr: input.label.ar,
          labelEn: input.label.en,
          legacyType: input.legacyType,
          groupId,
          position: await this.writer.nextTypePosition(tx, groupId),
        },
      });
    });
    return this.change(type.id, {
      before: null,
      after: projectTypeSnapshot(type),
    });
  }

  async update(
    typeId: string,
    input: UpdateProjectTypeInput,
  ): Promise<ProjectTypeChange> {
    const { before, after, projectsRetyped } = await this.writer.write(
      async (tx) => {
        const current = await findProjectType(tx, typeId);
        const restoring = input.archived === false && current.archivedAt;
        if (input.label || restoring) {
          const types = await tx.projectTypeEntry.findMany({
            select: TYPE_LABEL_COLUMNS,
          });
          const label = input.label ?? {
            ar: current.labelAr,
            en: current.labelEn,
          };
          assertTypeFree(label, types, typeId);
        }
        const legacyType = plannedLegacyType(current, input.legacyType);
        // A producer writing this key waits on the entry (trigger FOR
        // SHARE) until this commits; lock its projects before the entry.
        if (legacyType) await this.writer.lockProjectsOfKey(tx, current.key);
        const move = await this.planMove(tx, current, input.groupId);
        const updated = await tx.projectTypeEntry.update({
          where: { id: typeId },
          data: {
            ...(input.label && {
              labelAr: input.label.ar,
              labelEn: input.label.en,
            }),
            ...(legacyType && { legacyType }),
            archivedAt: archivedAtFor(
              input.archived,
              current.archivedAt,
              new Date(),
            ),
            ...(move && { groupId: move.groupId, position: move.position }),
          },
        });
        const retyped = legacyType
          ? await this.writer.rewriteLegacyType(tx, current.key, legacyType)
          : 0;
        return { before: current, after: updated, projectsRetyped: retyped };
      },
    );
    return this.change(typeId, {
      before: projectTypeSnapshot(before),
      after: projectTypeSnapshot(after),
      projectsRetyped,
    });
  }

  async reorder(
    groupId: string,
    input: ReorderProjectTypeTaxonomyInput,
  ): Promise<ProjectTypeChange> {
    const before = await this.writer.write(async (tx) => {
      await findProjectTypeGroup(tx, groupId);
      const current = await tx.projectTypeEntry.findMany({
        where: { groupId },
        select: { id: true },
        orderBy: [{ position: "asc" }, { id: "asc" }],
      });
      const currentIds = current.map((t) => t.id);
      assertSameProjectTypeChildren(input.ids, currentIds);
      await this.writer.applyOrder(
        tx,
        ORDERED_PROJECT_TYPE_TABLES.TYPE,
        input.ids,
      );
      return currentIds;
    });
    return {
      taxonomy: await this.taxonomy.view(),
      subjectType: PROJECT_TYPE_AUDIT_SUBJECTS.GROUP,
      subjectId: groupId,
      params: { before, after: input.ids },
    };
  }

  /** Every type, by id, zeros included. */
  async usage(): Promise<ProjectTypeUsageResponse> {
    const [types, byKey] = await Promise.all([
      this.prisma.projectTypeEntry.findMany({
        select: { id: true, key: true },
      }),
      this.writer.usageByKey(),
    ]);
    const byTypeId: ProjectTypeUsageResponse["byTypeId"] = {};
    for (const type of types) {
      byTypeId[type.id] = byKey.get(type.key) ?? { ...NO_PROJECT_TYPE_USAGE };
    }
    return { byTypeId };
  }

  /** Target group + position for a move, or null when it stays put. */
  private async planMove(
    tx: ProjectTypeTx,
    current: ProjectTypeEntry,
    targetGroupId: string | undefined,
  ): Promise<{ groupId: string; position: number } | null> {
    if (!targetGroupId || targetGroupId === current.groupId) return null;
    const target = await findProjectTypeGroup(tx, targetGroupId);
    return {
      groupId: target.id,
      position: await this.writer.nextTypePosition(tx, target.id),
    };
  }

  private async change(
    typeId: string,
    params: Record<string, unknown>,
  ): Promise<ProjectTypeChange> {
    return {
      taxonomy: await this.taxonomy.view(),
      subjectType: PROJECT_TYPE_AUDIT_SUBJECTS.TYPE,
      subjectId: typeId,
      params,
    };
  }
}

async function findProjectType(
  tx: ProjectTypeTx,
  typeId: string,
): Promise<ProjectTypeEntry> {
  const type = await tx.projectTypeEntry.findUnique({ where: { id: typeId } });
  if (!type) throw new NotFoundError("Project type not found");
  return type;
}

function assertTypeFree(
  label: LocalizedLabelInput,
  types: Parameters<typeof findDuplicateType>[1],
  excludeId?: string,
): void {
  const existingTypeId = findDuplicateType(label, types, excludeId);
  if (existingTypeId) throw duplicateType(existingTypeId);
}

function duplicateType(existingTypeId: string): ProjectTypeDuplicateError {
  return new ProjectTypeDuplicateError(
    "A project type with this name already exists",
    undefined,
    { existingTypeId },
  );
}

/**
 * The new legacy value, or null when it does not change. A type the old →
 * new map points at keeps the value that points at it (contract §3.4).
 */
function plannedLegacyType(
  current: ProjectTypeEntry,
  requested: ProjectType | undefined,
): ProjectType | null {
  if (requested === undefined || requested === current.legacyType) return null;
  const owner = legacyValueOwnedBy(current.key, LEGACY_PROJECT_TYPE_MAP);
  if (owner !== null && owner !== requested) {
    throw new ValidationError(
      "Request validation failed",
      `Old builds store ${owner} as this type, so its legacy type stays ${owner}.`,
      { field: "legacyType", legacyType: owner },
    );
  }
  return requested;
}
