import { NotFoundError } from "../../common/errors/app-error";
import {
  RoleNotDeletableError,
  RoleNotEditableError,
} from "../../common/errors/domain-errors";
import type { PrismaService } from "../../infra/prisma/prisma.service";

import { RoleRepository } from "./role.repository";

// =============================================================================
// RoleRepository write guards. The service decides what is editable; the
// row-level predicate here must agree with it, or a legal edit dies at the
// database (production round 1: live roles were refused here and surfaced
// as a 500).
// =============================================================================

function makePrisma() {
  const role = {
    updateMany: jest.fn(),
    deleteMany: jest.fn(),
    findFirst: jest.fn(),
    findUniqueOrThrow: jest.fn(),
  };
  const project = { updateMany: jest.fn() };
  // The transaction hands the callback the same delegates; a throw inside it
  // is what rolls the role write back in Postgres.
  const $transaction = jest.fn(async (cb: (tx: unknown) => unknown) =>
    cb({ role, project }),
  );
  return { role, project, $transaction };
}

function makeRepo() {
  const prisma = makePrisma();
  const repo = new RoleRepository(prisma as unknown as PrismaService);
  return { repo, prisma };
}

describe("RoleRepository.update", () => {
  it("lets a PUBLISHED, rolesFrozen project's role through the guard", async () => {
    const { repo, prisma } = makeRepo();
    prisma.role.updateMany.mockResolvedValue({ count: 1 });
    prisma.role.findUniqueOrThrow.mockResolvedValue({ id: "r1", title: "x" });

    await expect(repo.update("r1", { title: "x" })).resolves.toEqual({
      id: "r1",
      title: "x",
    });

    const where = prisma.role.updateMany.mock.calls[0][0].where;
    expect(where.id).toBe("r1");
    expect(where.project.deletedAt).toBeNull();
    // PUBLISHED regardless of rolesFrozen; drafts only while unfrozen.
    expect(where.project.OR).toEqual(
      expect.arrayContaining([
        { status: "PUBLISHED" },
        { status: "DRAFT", rolesFrozen: false },
      ]),
    );
  });

  it("maps a lost race to a 409 RoleNotEditableError, not a plain Error", async () => {
    const { repo, prisma } = makeRepo();
    prisma.role.updateMany.mockResolvedValue({ count: 0 });
    prisma.role.findFirst.mockResolvedValue({ id: "r1", project: {} });

    const err = await repo.update("r1", { title: "x" }).catch((e) => e);
    expect(err).toBeInstanceOf(RoleNotEditableError);
    expect(err.status).toBe(409);
  });

  it("maps a vanished role to 404", async () => {
    const { repo, prisma } = makeRepo();
    prisma.role.updateMany.mockResolvedValue({ count: 0 });
    prisma.role.findFirst.mockResolvedValue(null);

    await expect(repo.update("r1", { title: "x" })).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe("RoleRepository.update — sending the live project back to review", () => {
  it("writes the role and flips the project in one transaction, only while PUBLISHED", async () => {
    const { repo, prisma } = makeRepo();
    prisma.role.updateMany.mockResolvedValue({ count: 1 });
    prisma.project.updateMany.mockResolvedValue({ count: 1 });
    prisma.role.findUniqueOrThrow.mockResolvedValue({ id: "r1", title: "x" });

    await repo.update("r1", { title: "x" }, { sendProjectToReview: "pr1" });

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.project.updateMany).toHaveBeenCalledWith({
      where: { id: "pr1", status: "PUBLISHED", deletedAt: null },
      data: {
        status: "PENDING_REVIEW",
        submittedAt: expect.any(Date),
        moderatedAt: null,
        moderatedBy: null,
        rejectionReason: null,
      },
    });
  });

  it("rolls the role edit back with 409 when the project left PUBLISHED mid-save", async () => {
    const { repo, prisma } = makeRepo();
    prisma.role.updateMany.mockResolvedValue({ count: 1 });
    prisma.project.updateMany.mockResolvedValue({ count: 0 });

    const err = await repo
      .update("r1", { title: "x" }, { sendProjectToReview: "pr1" })
      .catch((e) => e);
    expect(err).toBeInstanceOf(RoleNotEditableError);
    expect(prisma.role.findUniqueOrThrow).not.toHaveBeenCalled();
  });
});

describe("RoleRepository.delete", () => {
  it("stays draft-only and maps a lost race to 409 RoleNotDeletableError", async () => {
    const { repo, prisma } = makeRepo();
    prisma.role.deleteMany.mockResolvedValue({ count: 0 });
    prisma.role.findFirst.mockResolvedValue({ id: "r1", project: {} });

    await expect(repo.delete("r1")).rejects.toBeInstanceOf(
      RoleNotDeletableError,
    );
    const where = prisma.role.deleteMany.mock.calls[0][0].where;
    expect(where.project).toEqual({
      deletedAt: null,
      status: "DRAFT",
      rolesFrozen: false,
      firstPublishedAt: null,
    });
    // QA 2026-11-02 (P0): the write itself refuses a role with history.
    expect(where.applications).toEqual({ none: {} });
    expect(where.bookings).toEqual({ none: {} });
  });
});
