import { Prisma } from "@prisma/client";

import type { PrismaService } from "../../../infra/prisma/prisma.service";
import { openableByProducer } from "../talent.repository";

import { SavedTalentRepository } from "./saved-talent.repository";

// =============================================================================
// SavedTalentRepository — the save's branches with a mocked client. The real
// transaction, lock and unique pair run in test/integration/saved-talent.spec.
// =============================================================================

// UX phase B7: switch off, so minors follow today's rule.
const MINORS = { switchOn: false, verifiedProducer: false };
const PRODUCER = {
  id: "p1",
  canSearchTalent: true,
  verified: false,
  minors: MINORS,
};

const ROW = {
  id: "s1",
  producerId: "p1",
  talentId: "t1",
  createdAt: new Date("2026-12-19T10:00:00.000Z"),
};

function uniqueViolation(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
    code: "P2002",
    clientVersion: "5.22.0",
  });
}

function setup() {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    savedTalent: {
      findUnique: jest.fn().mockResolvedValue(null),
      count: jest.fn().mockResolvedValue(0),
      create: jest.fn().mockResolvedValue(ROW),
    },
  };
  const prisma = {
    $transaction: jest
      .fn()
      .mockImplementation(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    savedTalent: {
      findUnique: jest.fn().mockResolvedValue(null),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      findMany: jest.fn().mockResolvedValue([]),
    },
  };
  const repo = new SavedTalentRepository(prisma as unknown as PrismaService);
  return { repo, tx, prisma };
}

describe("SavedTalentRepository.saveCapped", () => {
  it("locks the producer row, counts what the list shows, then inserts", async () => {
    const { repo, tx } = setup();
    await expect(repo.saveCapped(PRODUCER, "t1", 500)).resolves.toBe(ROW);
    const lock = tx.$queryRaw.mock.calls[0][0] as Prisma.Sql;
    expect(lock.sql).toContain('FROM "ProducerProfile"');
    expect(lock.sql).toContain("FOR NO KEY UPDATE");
    expect(lock.values).toEqual(["p1"]);
    expect(tx.savedTalent.count).toHaveBeenCalledWith({
      where: { producerId: "p1", talent: openableByProducer(PRODUCER) },
    });
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.savedTalent.count.mock.invocationCallOrder[0],
    );
    expect(tx.savedTalent.create).toHaveBeenCalledWith({
      data: { producerId: "p1", talentId: "t1" },
    });
  });

  it("counts with the search lock for a producer who cannot search", async () => {
    const { repo, tx } = setup();
    const locked = {
      id: "p1",
      canSearchTalent: false,
      verified: false,
      minors: MINORS,
    };
    await repo.saveCapped(locked, "t1", 500);
    expect(tx.savedTalent.count).toHaveBeenCalledWith({
      where: { producerId: "p1", talent: openableByProducer(locked) },
    });
  });

  it("returns an existing save as it is, even at the cap", async () => {
    const { repo, tx } = setup();
    tx.savedTalent.findUnique.mockResolvedValue(ROW);
    tx.savedTalent.count.mockResolvedValue(500);
    await expect(repo.saveCapped(PRODUCER, "t1", 500)).resolves.toBe(ROW);
    expect(tx.savedTalent.count).not.toHaveBeenCalled();
    expect(tx.savedTalent.create).not.toHaveBeenCalled();
  });

  it("returns null at the cap without inserting", async () => {
    const { repo, tx } = setup();
    tx.savedTalent.count.mockResolvedValue(500);
    await expect(repo.saveCapped(PRODUCER, "t1", 500)).resolves.toBeNull();
    expect(tx.savedTalent.create).not.toHaveBeenCalled();
  });

  it("allows the last slot under the cap", async () => {
    const { repo, tx } = setup();
    tx.savedTalent.count.mockResolvedValue(499);
    await expect(repo.saveCapped(PRODUCER, "t1", 500)).resolves.toBe(ROW);
  });

  it("answers the winner's row when a racing save takes the unique pair", async () => {
    const { repo, tx, prisma } = setup();
    tx.savedTalent.create.mockRejectedValue(uniqueViolation());
    prisma.savedTalent.findUnique.mockResolvedValue(ROW);
    await expect(repo.saveCapped(PRODUCER, "t1", 500)).resolves.toBe(ROW);
    expect(prisma.savedTalent.findUnique).toHaveBeenCalledWith({
      where: { producerId_talentId: { producerId: "p1", talentId: "t1" } },
    });
  });

  it("rethrows any other error", async () => {
    const { repo, tx, prisma } = setup();
    const boom = new Error("connection lost");
    tx.savedTalent.create.mockRejectedValue(boom);
    await expect(repo.saveCapped(PRODUCER, "t1", 500)).rejects.toBe(boom);
    expect(prisma.savedTalent.findUnique).not.toHaveBeenCalled();
  });
});

describe("SavedTalentRepository.unsave", () => {
  it("deletes the pair only", async () => {
    const { repo, prisma } = setup();
    await repo.unsave("p1", "t1");
    expect(prisma.savedTalent.deleteMany).toHaveBeenCalledWith({
      where: { producerId: "p1", talentId: "t1" },
    });
  });
});

describe("SavedTalentRepository.listOpenable", () => {
  it("reads the producer's openable rows newest first, one row over the limit", async () => {
    const { repo, prisma } = setup();
    await repo.listOpenable(PRODUCER, 20);
    const args = prisma.savedTalent.findMany.mock.calls[0][0];
    expect(args.where).toEqual({
      producerId: "p1",
      talent: openableByProducer(PRODUCER),
    });
    expect(args.orderBy).toEqual([{ createdAt: "desc" }, { id: "desc" }]);
    expect(args.take).toBe(21);
  });

  it("resumes strictly after the key's (createdAt, id)", async () => {
    const { repo, prisma } = setup();
    const at = new Date("2026-12-18T10:00:00.000Z");
    await repo.listOpenable(PRODUCER, 20, { createdAt: at, id: "s2" });
    const args = prisma.savedTalent.findMany.mock.calls[0][0];
    expect(args.where.OR).toEqual([
      { createdAt: { lt: at } },
      { createdAt: at, id: { lt: "s2" } },
    ]);
  });
});

describe("openableByProducer", () => {
  it("adds the search lock only for a producer who has not unlocked search", () => {
    const open = openableByProducer(PRODUCER);
    const locked = openableByProducer({ ...PRODUCER, canSearchTalent: false });
    expect(locked.AND).toEqual([
      ...(open.AND as Prisma.TalentProfileWhereInput[]),
      { applications: { some: { role: { project: { producerId: "p1" } } } } },
    ]);
  });

  it("always applies the deletion, hide and block rules", () => {
    const where = openableByProducer(PRODUCER);
    expect(where).toMatchObject({
      deletedAt: null,
      hiddenAt: null,
      NOT: { blockedProducers: { has: "p1" } },
    });
  });
});
