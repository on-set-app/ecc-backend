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
    role: { findMany: jest.fn(), updateMany: jest.fn() },
    project: {
      update: jest.fn(),
      updateMany: jest.fn(),
      findFirst: jest.fn(),
      count: jest.fn(),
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
      repo.update(
        "pr1",
        { status: "PENDING_REVIEW" },
        { expectStatus: "PUBLISHED" },
      ),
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
    prisma.project.findFirst.mockResolvedValue({
      id: "pr1",
      status: "CLOSED",
      roles: [],
    });

    const err = await repo
      .update(
        "pr1",
        { status: "PENDING_REVIEW" },
        { expectStatus: "PUBLISHED" },
      )
      .catch((e) => e);
    expect(err).toBeInstanceOf(ProjectNotEditableError);
    expect(err.status).toBe(409);
  });

  // Round 4 set 3: a set-2 build echoing the stored type leaves nothing to
  // write. Prisma answers updateMany({ data: {} }) with count 0 without a
  // query, which must not read as "it changed state".
  it("checks the guard without writing when the patch is empty", async () => {
    const { repo, prisma } = makeRepo();
    prisma.project.count.mockResolvedValue(1);
    prisma.project.findFirst.mockResolvedValue({ id: "pr1", roles: [] });

    await expect(
      repo.update("pr1", {}, { expectStatus: "PUBLISHED" }),
    ).resolves.toEqual({ id: "pr1", roles: [] });

    expect(prisma.project.count).toHaveBeenCalledWith({
      where: { id: "pr1", deletedAt: null, status: "PUBLISHED" },
    });
    expect(prisma.project.updateMany).not.toHaveBeenCalled();
  });

  it("still answers 409 for an empty patch when the status moved", async () => {
    const { repo, prisma } = makeRepo();
    prisma.project.count.mockResolvedValue(0);
    prisma.project.findFirst.mockResolvedValue({
      id: "pr1",
      status: "CLOSED",
      roles: [],
    });

    await expect(
      repo.update("pr1", {}, { expectStatus: "PUBLISHED" }),
    ).rejects.toBeInstanceOf(ProjectNotEditableError);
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

describe("ProjectRepository.closeRolesPastDeadline — apply deadlines", () => {
  it("closes a role only once its deadline day has ended in Cairo (round 4, G)", async () => {
    const { repo, prisma } = makeRepo();
    prisma.role.findMany.mockResolvedValue([]);
    // 23:30 on 2026-01-15 in Cairo (UTC+2): a deadline on the 15th (stored
    // 2026-01-15T00:00Z) is still open; one on the 14th has passed.
    const now = new Date("2026-01-15T21:30:00.000Z");

    await repo.closeRolesPastDeadline(now, 50);

    const or = prisma.role.findMany.mock.calls[0][0].where.project.OR;
    expect(or).toContainEqual({
      applyDeadline: { not: null, lt: new Date("2026-01-14T22:00:00.000Z") },
    });
  });
});

describe("ProjectRepository.closeRolesPastDeadline — ended shoots", () => {
  it("closes a role only once its last shoot day has ended in Cairo", async () => {
    const { repo, prisma } = makeRepo();
    prisma.role.findMany.mockResolvedValue([]);
    // 23:30 on 2026-01-15 in Cairo (UTC+2): a shoot whose last day is the
    // 15th (shootEnd 2026-01-15T00:00Z) is still running.
    const now = new Date("2026-01-15T21:30:00.000Z");

    await repo.closeRolesPastDeadline(now, 50);

    const or = prisma.role.findMany.mock.calls[0][0].where.project.OR;
    expect(or).toContainEqual({
      shootEnd: { not: null, lt: new Date("2026-01-14T22:00:00.000Z") },
    });
  });
});
