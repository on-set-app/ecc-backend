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
  return {
    role: {
      updateMany: jest.fn(),
      deleteMany: jest.fn(),
      findFirst: jest.fn(),
      findUniqueOrThrow: jest.fn(),
    },
  };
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

describe("RoleRepository.delete", () => {
  it("stays draft-only and maps a lost race to 409 RoleNotDeletableError", async () => {
    const { repo, prisma } = makeRepo();
    prisma.role.deleteMany.mockResolvedValue({ count: 0 });
    prisma.role.findFirst.mockResolvedValue({ id: "r1", project: {} });

    await expect(repo.delete("r1")).rejects.toBeInstanceOf(
      RoleNotDeletableError,
    );
    expect(prisma.role.deleteMany.mock.calls[0][0].where.project).toEqual({
      deletedAt: null,
      status: "DRAFT",
      rolesFrozen: false,
    });
  });
});
