import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import { PrismaService } from "../../infra/prisma/prisma.service";

import { PROJECT_TYPE_TAXONOMY_META_ID } from "./seed/project-type-migration-sql";

// =============================================================================
// Read side of the project type list: the revision counter and the whole
// tree. Writes live in the admin module (admin/project-types).
// =============================================================================

const BY_POSITION = [{ position: "asc" }, { id: "asc" }] as const;

export const PROJECT_TYPE_TAXONOMY_TREE = {
  orderBy: [...BY_POSITION],
  include: { types: { orderBy: [...BY_POSITION] } },
} satisfies Prisma.ProjectTypeGroupFindManyArgs;

export type ProjectTypeGroupTreeRow = Prisma.ProjectTypeGroupGetPayload<
  typeof PROJECT_TYPE_TAXONOMY_TREE
>;

export interface ProjectTypeSnapshotRows {
  revision: number;
  groups: ProjectTypeGroupTreeRow[];
}

@Injectable()
export class ProjectTypeTaxonomyRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** One primary-key read. 0 only if the meta row is missing. */
  async readRevision(): Promise<number> {
    const meta = await this.prisma.projectTypeTaxonomyMeta.findUnique({
      where: { id: PROJECT_TYPE_TAXONOMY_META_ID },
      select: { revision: true },
    });
    return meta?.revision ?? 0;
  }

  /**
   * Revision and tree read in one REPEATABLE READ snapshot, so the tree is
   * exactly the one that revision names (admin writes bump it in the same
   * transaction as the change).
   */
  async readSnapshot(): Promise<ProjectTypeSnapshotRows> {
    const [meta, groups] = await this.prisma.$transaction(
      [
        this.prisma.projectTypeTaxonomyMeta.findUnique({
          where: { id: PROJECT_TYPE_TAXONOMY_META_ID },
          select: { revision: true },
        }),
        this.prisma.projectTypeGroup.findMany(PROJECT_TYPE_TAXONOMY_TREE),
      ],
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    return { revision: meta?.revision ?? 0, groups };
  }
}
