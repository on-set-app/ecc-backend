import type { PrismaService } from "../../infra/prisma/prisma.service";

import { BadgeRepository } from "./badge.repository";

// =============================================================================
// BadgeRepository spec — the arithmetic and the query shape. The SQL itself
// runs for real in test/integration/app-badge.spec.ts.
//   - badge = unread bell rows (minus MESSAGE_RECEIVED) + unread open threads
//   - one grouped query per half, whatever the number of recipients
//   - every requested user is in the result, 0 when nothing is unseen
// =============================================================================

function makePrisma() {
  return {
    notification: { groupBy: jest.fn().mockResolvedValue([]) },
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
}

function makeRepo() {
  const prisma = makePrisma();
  const repo = new BadgeRepository(prisma as unknown as PrismaService);
  return { repo, prisma };
}

describe("BadgeRepository.countForUsers", () => {
  it("adds unread bell rows and unread threads per user", async () => {
    const { repo, prisma } = makeRepo();
    prisma.notification.groupBy.mockResolvedValueOnce([
      { userId: "u1", _count: { _all: 2 } },
      { userId: "u2", _count: { _all: 5 } },
    ]);
    prisma.$queryRaw.mockResolvedValueOnce([
      { userId: "u1", count: 3 },
      { userId: "u3", count: 1 },
    ]);

    const badges = await repo.countForUsers(["u1", "u2", "u3", "u4"]);

    expect(badges.get("u1")).toBe(5);
    expect(badges.get("u2")).toBe(5);
    expect(badges.get("u3")).toBe(1);
    expect(badges.get("u4")).toBe(0);
  });

  it("counts every recipient in one bell query and one thread query", async () => {
    const { repo, prisma } = makeRepo();

    await repo.countForUsers(["u1", "u2", "u3"]);

    expect(prisma.notification.groupBy).toHaveBeenCalledTimes(1);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it("leaves MESSAGE_RECEIVED bell rows out: messages count by thread", async () => {
    const { repo, prisma } = makeRepo();

    await repo.countForUsers(["u1"]);

    expect(prisma.notification.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        by: ["userId"],
        where: {
          userId: { in: ["u1"] },
          readAt: null,
          type: { not: "MESSAGE_RECEIVED" },
        },
      }),
    );
  });

  it("asks for each user once even when they repeat", async () => {
    const { repo, prisma } = makeRepo();

    await repo.countForUsers(["u1", "u1", "u2"]);

    expect(prisma.notification.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: { in: ["u1", "u2"] } }),
      }),
    );
  });

  it("skips the database entirely for an empty batch", async () => {
    const { repo, prisma } = makeRepo();

    const badges = await repo.countForUsers([]);

    expect(badges.size).toBe(0);
    expect(prisma.notification.groupBy).not.toHaveBeenCalled();
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it("coerces a driver-returned bigint count to a number", async () => {
    const { repo, prisma } = makeRepo();
    prisma.$queryRaw.mockResolvedValueOnce([
      { userId: "u1", count: BigInt(2) },
    ]);

    const badges = await repo.countForUsers(["u1"]);

    expect(badges.get("u1")).toBe(2);
  });
});

describe("BadgeRepository.countForUser", () => {
  it("returns the single user's badge", async () => {
    const { repo, prisma } = makeRepo();
    prisma.notification.groupBy.mockResolvedValueOnce([
      { userId: "u1", _count: { _all: 1 } },
    ]);
    prisma.$queryRaw.mockResolvedValueOnce([{ userId: "u1", count: 2 }]);

    await expect(repo.countForUser("u1")).resolves.toBe(3);
  });

  it("returns 0 when nothing is unseen", async () => {
    const { repo } = makeRepo();

    await expect(repo.countForUser("u1")).resolves.toBe(0);
  });
});
