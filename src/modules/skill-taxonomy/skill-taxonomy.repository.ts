import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import { PrismaService } from "../../infra/prisma/prisma.service";

// =============================================================================
// Read side of the skills taxonomy: the revision counter and the whole tree.
// Writes live in the admin module (admin/skill-taxonomy).
// =============================================================================

/** Id of the single SkillTaxonomyMeta row. */
export const SKILL_TAXONOMY_META_ID = 1;

const BY_POSITION = [{ position: "asc" }, { id: "asc" }] as const;

export const SKILL_TAXONOMY_TREE = {
  orderBy: [...BY_POSITION],
  include: {
    sections: {
      orderBy: [...BY_POSITION],
      include: { skills: { orderBy: [...BY_POSITION] } },
    },
  },
} satisfies Prisma.SkillGroupFindManyArgs;

export type SkillGroupTreeRow = Prisma.SkillGroupGetPayload<
  typeof SKILL_TAXONOMY_TREE
>;

export interface SkillTaxonomySnapshotRows {
  revision: number;
  groups: SkillGroupTreeRow[];
}

@Injectable()
export class SkillTaxonomyRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** One primary-key read. 0 only if the meta row is missing. */
  async readRevision(): Promise<number> {
    const meta = await this.prisma.skillTaxonomyMeta.findUnique({
      where: { id: SKILL_TAXONOMY_META_ID },
      select: { revision: true },
    });
    return meta?.revision ?? 0;
  }

  /**
   * Revision and tree read in one REPEATABLE READ snapshot, so the tree is
   * exactly the one that revision names (admin writes bump it in the same
   * transaction as the change).
   */
  async readSnapshot(): Promise<SkillTaxonomySnapshotRows> {
    const [meta, groups] = await this.prisma.$transaction(
      [
        this.prisma.skillTaxonomyMeta.findUnique({
          where: { id: SKILL_TAXONOMY_META_ID },
          select: { revision: true },
        }),
        this.prisma.skillGroup.findMany(SKILL_TAXONOMY_TREE),
      ],
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    return { revision: meta?.revision ?? 0, groups };
  }
}
