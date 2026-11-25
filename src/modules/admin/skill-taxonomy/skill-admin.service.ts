import { Injectable } from "@nestjs/common";
import type { Skill } from "@prisma/client";

import type {
  CreateSkillInput,
  LocalizedLabelInput,
  ReorderSkillTaxonomyInput,
  SkillUsageResponse,
  UpdateSkillInput,
} from "@shared";

import { NotFoundError } from "../../../common/errors/app-error";
import {
  SkillInUseError,
  SkillTaxonomyDuplicateError,
} from "../../../common/errors/domain-errors";
import { PrismaService } from "../../../infra/prisma/prisma.service";
import { SkillTaxonomyService } from "../../skill-taxonomy/skill-taxonomy.service";

import { assertSameChildren } from "./skill-group-admin.service";
import { findSection } from "./skill-section-admin.service";
import {
  archivedAtFor,
  skillSnapshot,
  SKILL_TAXONOMY_AUDIT_SUBJECTS,
  type SkillTaxonomyChange,
} from "./skill-taxonomy.change";
import { allowedLevels, findDuplicateSkill } from "./skill-taxonomy.rules";
import {
  ORDERED_TAXONOMY_TABLES,
  SkillTaxonomyWriteRepository,
  type TaxonomyTx,
} from "./skill-taxonomy-write.repository";

const SKILL_LABEL_COLUMNS = {
  id: true,
  value: true,
  labelAr: true,
  labelEn: true,
  archivedAt: true,
} as const;

/**
 * Skills: create (value = the normalized Arabic label, permanent), edit,
 * archive/restore, move between sections, delete when unused, reorder, and
 * usage counts.
 */
@Injectable()
export class SkillAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly writer: SkillTaxonomyWriteRepository,
    private readonly taxonomy: SkillTaxonomyService,
  ) {}

  async create(
    sectionId: string,
    input: CreateSkillInput,
  ): Promise<SkillTaxonomyChange> {
    const skill = await this.writer.write(async (tx) => {
      await findSection(tx, sectionId);
      await assertLabelFree(tx, input.label);
      return tx.skill.create({
        data: {
          // The contract's LabelText already trimmed and single-spaced it.
          value: input.label.ar,
          labelAr: input.label.ar,
          labelEn: input.label.en,
          sectionId,
          warn: input.warn,
          hideForKids: input.hideForKids,
          position: await this.writer.nextSkillPosition(tx, sectionId),
        },
      });
    });
    return this.change(skill.id, { before: null, after: skillSnapshot(skill) });
  }

  async update(
    skillId: string,
    input: UpdateSkillInput,
  ): Promise<SkillTaxonomyChange> {
    const { before, after, levelsStripped } = await this.writer.write(
      async (tx) => {
        const current = await findSkill(tx, skillId);
        const label = input.label ?? {
          ar: current.labelAr,
          en: current.labelEn,
        };
        const restoring = input.archived === false && current.archivedAt;
        if (input.label || restoring) {
          await assertLabelFree(tx, label, skillId);
        }
        const move = await this.planMove(tx, current, input.sectionId);
        const updated = await tx.skill.update({
          where: { id: skillId },
          data: {
            ...(input.label && {
              labelAr: input.label.ar,
              labelEn: input.label.en,
            }),
            ...(input.warn !== undefined && { warn: input.warn }),
            ...(input.hideForKids !== undefined && {
              hideForKids: input.hideForKids,
            }),
            archivedAt: archivedAtFor(
              input.archived,
              current.archivedAt,
              new Date(),
            ),
            ...(move && { sectionId: move.sectionId, position: move.position }),
          },
        });
        const stripped = move?.scaleChanged
          ? await this.writer.stripLevels(
              tx,
              [current.value],
              allowedLevels(move.levels),
            )
          : 0;
        return { before: current, after: updated, levelsStripped: stripped };
      },
    );
    return this.change(skillId, {
      before: skillSnapshot(before),
      after: skillSnapshot(after),
      levelsStripped,
    });
  }

  /** Only a skill no talent or role holds; otherwise archive it. */
  async remove(skillId: string): Promise<SkillTaxonomyChange> {
    const skill = await this.writer.write(async (tx) => {
      const current = await findSkill(tx, skillId);
      const usage = (await this.writer.usageByValue(tx, [current.value])).get(
        current.value,
      );
      if (usage && (usage.talents > 0 || usage.roles > 0)) {
        throw new SkillInUseError(
          "Skill is in use",
          "Talents or roles still hold this skill; archive it instead.",
          { ...usage },
        );
      }
      await tx.skill.delete({ where: { id: skillId } });
      return current;
    });
    return this.change(skillId, { before: skillSnapshot(skill), after: null });
  }

  async reorder(
    sectionId: string,
    input: ReorderSkillTaxonomyInput,
  ): Promise<SkillTaxonomyChange> {
    const before = await this.writer.write(async (tx) => {
      await findSection(tx, sectionId);
      const current = await tx.skill.findMany({
        where: { sectionId },
        select: { id: true },
        orderBy: [{ position: "asc" }, { id: "asc" }],
      });
      const currentIds = current.map((s) => s.id);
      assertSameChildren(input.ids, currentIds);
      await this.writer.applyOrder(
        tx,
        ORDERED_TAXONOMY_TABLES.SKILL,
        input.ids,
      );
      return currentIds;
    });
    return {
      taxonomy: await this.taxonomy.view(),
      subjectType: SKILL_TAXONOMY_AUDIT_SUBJECTS.SECTION,
      subjectId: sectionId,
      params: { before, after: input.ids },
    };
  }

  /** Per skill id; skills nobody uses are omitted (read as zeros). */
  async usage(): Promise<SkillUsageResponse> {
    const skills = await this.prisma.skill.findMany({
      select: { id: true, value: true },
    });
    const byValue = await this.writer.usageByValue(
      this.prisma,
      skills.map((s) => s.value),
    );
    const bySkillId: SkillUsageResponse["bySkillId"] = {};
    for (const skill of skills) {
      const usage = byValue.get(skill.value);
      if (usage) bySkillId[skill.id] = usage;
    }
    return { bySkillId };
  }

  /** Target section + position for a move, or null when it stays put. */
  private async planMove(
    tx: TaxonomyTx,
    current: Skill,
    targetSectionId: string | undefined,
  ): Promise<{
    sectionId: string;
    position: number;
    levels: Awaited<ReturnType<typeof findSection>>["levels"];
    scaleChanged: boolean;
  } | null> {
    if (!targetSectionId || targetSectionId === current.sectionId) return null;
    const [source, target] = await Promise.all([
      findSection(tx, current.sectionId),
      findSection(tx, targetSectionId),
    ]);
    return {
      sectionId: target.id,
      position: await this.writer.nextSkillPosition(tx, target.id),
      levels: target.levels,
      scaleChanged: source.levels !== target.levels,
    };
  }

  private async change(
    skillId: string,
    params: Record<string, unknown>,
  ): Promise<SkillTaxonomyChange> {
    return {
      taxonomy: await this.taxonomy.view(),
      subjectType: SKILL_TAXONOMY_AUDIT_SUBJECTS.SKILL,
      subjectId: skillId,
      params,
    };
  }
}

async function findSkill(tx: TaxonomyTx, skillId: string): Promise<Skill> {
  const skill = await tx.skill.findUnique({ where: { id: skillId } });
  if (!skill) throw new NotFoundError("Skill not found");
  return skill;
}

async function assertLabelFree(
  tx: TaxonomyTx,
  label: LocalizedLabelInput,
  excludeId?: string,
): Promise<void> {
  const skills = await tx.skill.findMany({ select: SKILL_LABEL_COLUMNS });
  const existingSkillId = findDuplicateSkill(label, skills, excludeId);
  if (existingSkillId) {
    throw new SkillTaxonomyDuplicateError(
      "A skill with this name already exists",
      undefined,
      { existingSkillId },
    );
  }
}
