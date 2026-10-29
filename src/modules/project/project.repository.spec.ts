import { NotFoundError } from "../../common/errors/app-error";
import { ProjectNotEditableError } from "../../common/errors/domain-errors";
import type { PrismaService } from "../../infra/prisma/prisma.service";

import { ProjectRepository } from "./project.repository";

// =============================================================================
// ProjectRepository.update status guard (production round 1 review). The
// service decides what a patch may do from a read; between that read and the
// write a close, reject or submit can land. A guarded write re-asserts the
// status the decision was made on, so a stale "it is live" can never write
// PENDING_REVIEW over a CLOSED or REJECTED project.
// =============================================================================

function makePrisma() {
  return {
    project: {
      update: jest.fn(),
      updateMany: jest.fn(),
      findFirst: jest.fn(),
    },
  };
}

function makeRepo() {
  const prisma = makePrisma();
  const repo = new ProjectRepository(prisma as unknown as PrismaService);
  return { repo, prisma };
}

describe("ProjectRepository.update — expected-status guard", () => {
  it("writes only while the project is still in the expected status", async () => {
    const { repo, prisma } = makeRepo();
    prisma.project.updateMany.mockResolvedValue({ count: 1 });
    prisma.project.findFirst.mockResolvedValue({ id: "pr1", roles: [] });

    await expect(
      repo.update("pr1", { status: "PENDING_REVIEW" }, { expectStatus: "PUBLISHED" }),
    ).resolves.toEqual({ id: "pr1", roles: [] });

    expect(prisma.project.updateMany).toHaveBeenCalledWith({
      where: { id: "pr1", deletedAt: null, status: "PUBLISHED" },
      data: { status: "PENDING_REVIEW" },
    });
    expect(prisma.project.update).not.toHaveBeenCalled();
  });

  it("maps a project that changed state mid-save to 409, leaving it untouched", async () => {
    const { repo, prisma } = makeRepo();
    prisma.project.updateMany.mockResolvedValue({ count: 0 });
    prisma.project.findFirst.mockResolvedValue({ id: "pr1", status: "CLOSED", roles: [] });

    const err = await repo
      .update("pr1", { status: "PENDING_REVIEW" }, { expectStatus: "PUBLISHED" })
      .catch((e) => e);
    expect(err).toBeInstanceOf(ProjectNotEditableError);
    expect(err.status).toBe(409);
  });

  it("maps a project deleted mid-save to 404", async () => {
    const { repo, prisma } = makeRepo();
    prisma.project.updateMany.mockResolvedValue({ count: 0 });
    prisma.project.findFirst.mockResolvedValue(null);

    await expect(
      repo.update("pr1", { title: "x" }, { expectStatus: "DRAFT" }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("keeps the unguarded single-row update when no status is expected", async () => {
    const { repo, prisma } = makeRepo();
    prisma.project.update.mockResolvedValue({ id: "pr1", roles: [] });

    await repo.update("pr1", { title: "x" });

    expect(prisma.project.update).toHaveBeenCalled();
    expect(prisma.project.updateMany).not.toHaveBeenCalled();
  });
});
