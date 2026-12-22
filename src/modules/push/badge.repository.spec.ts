import type { Prisma } from "@prisma/client";

import type { PrismaService } from "../../infra/prisma/prisma.service";

import { BadgeRepository } from "./badge.repository";

// =============================================================================
// BadgeRepository spec — the arithmetic and the query shape. The SQL itself
// runs for real in test/integration/app-badge.spec.ts.
//   - badge = unread bell rows (minus MESSAGE_RECEIVED)
//           + open threads with an unread USER message from the other side
//   - one event counts once: SYSTEM lines never count (their event already
//     counts through its bell row)
//   - one grouped query per half, whatever the number of recipients, with
//     the user ids bound as parameters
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

/** The thread query handed to $queryRaw: its SQL (one line) and bindings. */
function threadQuery(prisma: ReturnType<typeof makePrisma>): {
  text: string;
  values: unknown[];
} {
  const sql = prisma.$queryRaw.mock.calls[0][0] as Prisma.Sql;
  return { text: sql.text.replace(/\s+/g, " "), values: sql.values };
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

describe("BadgeRepository thread query", () => {
  it("counts a thread only for an unread USER message from the other side", async () => {
    const { repo, prisma } = makeRepo();

    await repo.countForUsers(["u1"]);

    const { text } = threadQuery(prisma);
    expect(text).toContain(`m."kind" = 'USER'`);
    // UX phase B6: by the sender's role, as the Messages tab decides it, so
    // a team member's message is not unread for the project's producer.
    expect(text).toContain(`LEFT JOIN "User" f ON f."id" = m."fromId"`);
    expect(text).toContain(`f."role"::text IS DISTINCT FROM v."side"`);
    expect(text).toContain(`'TALENT' AS "side"`);
    expect(text).toContain(`th."producerLastReadAt", 'PRODUCER'`);
    expect(text).not.toContain(`m."fromId" IS DISTINCT FROM v."userId"`);
  });

  it("never counts SYSTEM lines: their event already counts through its bell row", async () => {
    const { repo, prisma } = makeRepo();

    await repo.countForUsers(["u1"]);

    const { text } = threadQuery(prisma);
    expect(text).not.toContain("SYSTEM");
    expect(text).not.toContain(`m."toId"`);
  });

  // UX phase B2: the talent half drops a rejected application's thread.
  it("leaves a talent's rejected-application thread out, never a producer's", async () => {
    const { repo, prisma } = makeRepo();

    await repo.countForUsers(["u1"]);

    const { text } = threadQuery(prisma);
    const [talentHalf, producerHalf] = text.split("UNION ALL");
    expect(talentHalf).toContain(
      `NOT EXISTS ( SELECT 1 FROM "Application" a WHERE a."id" = th."applicationId" AND a."status" = 'REJECTED' )`,
    );
    expect(producerHalf).not.toContain("REJECTED");
  });

  it("probes Message(threadId, createdAt) as a range above the read mark", async () => {
    const { repo, prisma } = makeRepo();

    await repo.countForUsers(["u1"]);

    const { text } = threadQuery(prisma);
    expect(text).toContain('WHERE EXISTS ( SELECT 1 FROM "Message" m');
    expect(text).toContain(`m."threadId" = v."threadId"`);
    expect(text).toContain(
      `m."createdAt" > COALESCE(v."readAt", '-infinity'::timestamp)`,
    );
  });

  it("binds the user ids as parameters, once per thread side", async () => {
    const { repo, prisma } = makeRepo();

    await repo.countForUsers(["u1", "u2"]);

    const { text, values } = threadQuery(prisma);
    expect(values).toEqual(["u1", "u2", "u1", "u2"]);
    expect(text).not.toContain("u1");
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
