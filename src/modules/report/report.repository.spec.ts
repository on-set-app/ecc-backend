import type { PrismaService } from "../../infra/prisma/prisma.service";

import { ReportRepository } from "./report.repository";
import type { ReportListFilter } from "./report.types";

// =============================================================================
// ReportRepository.listForAdminWithReporter — the admin queue's WHERE. Each
// filter narrows only when given; the order and keyset paging stay as they
// were. Round 4 set 3 follow-up adds `source` (DIRECT | BLOCK).
// =============================================================================

function makeRepo() {
  const findMany = jest.fn().mockResolvedValue([]);
  const prisma = { report: { findMany } };
  return {
    repo: new ReportRepository(prisma as unknown as PrismaService),
    findMany,
  };
}

async function whereFor(filter: ReportListFilter): Promise<unknown> {
  const { repo, findMany } = makeRepo();
  await repo.listForAdminWithReporter(filter);
  return (findMany.mock.calls[0][0] as { where: unknown }).where;
}

describe("ReportRepository.listForAdminWithReporter", () => {
  it("filters nothing when no filter is given", async () => {
    expect(await whereFor({ limit: 20 })).toEqual({});
  });

  it.each(["DIRECT", "BLOCK"] as const)(
    "narrows to source %s",
    async (source) => {
      expect(await whereFor({ source, limit: 20 })).toEqual({ source });
    },
  );

  it("combines source with status and priority", async () => {
    expect(
      await whereFor({
        status: "OPEN",
        priority: "HIGH",
        source: "BLOCK",
        limit: 20,
      }),
    ).toEqual({ status: "OPEN", priority: "HIGH", source: "BLOCK" });
  });

  it("keeps the queue order and the keyset page", async () => {
    const { repo, findMany } = makeRepo();
    await repo.listForAdminWithReporter({
      source: "DIRECT",
      cursorId: "r9",
      limit: 5,
    });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ priority: "desc" }, { createdAt: "asc" }, { id: "asc" }],
        take: 6,
        cursor: { id: "r9" },
        skip: 1,
      }),
    );
  });
});

// =============================================================================
// UX phase B5: create. With a tick, the priority bump, the report and the
// tick are one transaction; without one (old builds) it is the plain
// bump-then-create of before, with no transaction.
// =============================================================================

function makeWriteRepo() {
  const calls: string[] = [];
  const client = (where: string) => ({
    report: {
      updateMany: jest.fn(async () => {
        calls.push(`${where}:bump`);
        return { count: 2 };
      }),
      create: jest.fn(async () => {
        calls.push(`${where}:create`);
        return { id: "r1" };
      }),
    },
    user: {
      findUniqueOrThrow: jest.fn(async () => ({ locale: "ar" })),
    },
    userConsent: {
      createMany: jest.fn(async () => {
        calls.push(`${where}:tick`);
        return { count: 1 };
      }),
    },
  });
  const tx = client("tx");
  const prisma = {
    ...client("pool"),
    $transaction: jest.fn(async (run: (t: typeof tx) => Promise<unknown>) =>
      run(tx),
    ),
  };
  return {
    repo: new ReportRepository(prisma as unknown as PrismaService),
    prisma,
    calls,
  };
}

const REPORT_DATA = {
  reporterId: "u1",
  subjectType: "PROJECT" as const,
  subjectId: "p1",
  reason: "SPAM" as const,
};

describe("ReportRepository.create", () => {
  it.each([
    [true, ["pool:bump", "pool:create"]],
    [false, ["pool:create"]],
  ])(
    "without a tick (bump %s): the plain writes, no transaction",
    async (bump, expected) => {
      const { repo, prisma, calls } = makeWriteRepo();
      await repo.create(REPORT_DATA, { userId: "u1", items: [] }, bump);
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(calls).toEqual(expected);
    },
  );

  it.each([
    [true, ["tx:bump", "tx:create", "tx:tick"]],
    [false, ["tx:create", "tx:tick"]],
  ])(
    "with a tick (bump %s): bump, report and tick in one transaction",
    async (bump, expected) => {
      const { repo, prisma, calls } = makeWriteRepo();
      await repo.create(
        REPORT_DATA,
        {
          userId: "u1",
          items: [{ kind: "REPORT_GOOD_FAITH", version: "2026-12-21" }],
        },
        bump,
      );
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(calls).toEqual(expected);
    },
  );
});
