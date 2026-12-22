import type { PrismaService } from "../../infra/prisma/prisma.service";

import { ApplicationNoteRepository } from "./application-note.repository";

// =============================================================================
// ApplicationNoteRepository spec — UX phase B6: every read is scoped to its
// reader. A note written before teams existed (teamVisible false) is listed,
// counted and found for its author only; team notes for everyone the service
// let through.
// =============================================================================

const VISIBLE_TO_U1 = {
  OR: [{ teamVisible: true }, { authorUserId: "u1" }],
};

function makeRepo() {
  const prisma = {
    applicationNote: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      groupBy: jest
        .fn()
        .mockResolvedValue([{ applicationId: "a1", _count: { _all: 2 } }]),
    },
  };
  const repo = new ApplicationNoteRepository(
    prisma as unknown as PrismaService,
  );
  return { repo, prisma };
}

describe("ApplicationNoteRepository — reads scoped to the reader", () => {
  it("lists the team's notes and the reader's own private ones", async () => {
    const { repo, prisma } = makeRepo();
    await repo.listForApplication("a1", "u1");
    expect(prisma.applicationNote.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { applicationId: "a1", ...VISIBLE_TO_U1 },
      }),
    );
  });

  it("finds a note only when the reader may see it", async () => {
    const { repo, prisma } = makeRepo();
    await expect(repo.findOne("n1", "a1", "u1")).resolves.toBeNull();
    expect(prisma.applicationNote.findFirst).toHaveBeenCalledWith({
      where: { id: "n1", applicationId: "a1", ...VISIBLE_TO_U1 },
    });
  });

  it("counts by the same rule", async () => {
    const { repo, prisma } = makeRepo();
    const counts = await repo.countByApplication(["a1", "a2"], "u1");
    expect(prisma.applicationNote.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { applicationId: { in: ["a1", "a2"] }, ...VISIBLE_TO_U1 },
      }),
    );
    expect([...counts]).toEqual([["a1", 2]]);
  });

  it("counts nothing for no applications, without a query", async () => {
    const { repo, prisma } = makeRepo();
    await expect(repo.countByApplication([], "u1")).resolves.toEqual(new Map());
    expect(prisma.applicationNote.groupBy).not.toHaveBeenCalled();
  });
});
