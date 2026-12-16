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
