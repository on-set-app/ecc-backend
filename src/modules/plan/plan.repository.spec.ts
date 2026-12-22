import type { PrismaService } from "../../infra/prisma/prisma.service";

import { PlanRepository } from "./plan.repository";

// =============================================================================
// UX phase B4: PlanRepository.change. The change time is the database clock,
// read after the row lock, never the app server's clock.
// =============================================================================

const DB_NOW = new Date("2026-12-21T10:00:00.123Z");

function makeRepo(current: { plan: "FREE" | "PRO" } | null) {
  const sql: string[] = [];
  const tx = {
    $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
      const text = strings.join("?");
      sql.push(text);
      if (text.includes("FOR NO KEY UPDATE")) {
        return current ? [{ ...current, planChangedAt: null }] : [];
      }
      if (text.includes("clock_timestamp()")) return [{ now: DB_NOW }];
      throw new Error(`unexpected query: ${text}`);
    }),
    user: {
      update: jest.fn(async (args: { data: { planChangedAt: Date } }) => ({
        plan: "PRO",
        planChangedAt: args.data.planChangedAt,
      })),
      findUniqueOrThrow: jest.fn(async () => ({ locale: "en" })),
    },
    planChange: { create: jest.fn(async () => ({ id: "pc1" })) },
    userConsent: { createMany: jest.fn(async () => ({ count: 1 })) },
  };
  const prisma = {
    $transaction: jest.fn(async (run: (t: typeof tx) => Promise<unknown>) =>
      run(tx),
    ),
  };
  return {
    repo: new PlanRepository(prisma as unknown as PrismaService),
    tx,
    sql,
  };
}

describe("PlanRepository.change", () => {
  it("stamps the plan and its history row with the database clock, read after the lock", async () => {
    const { repo, tx, sql } = makeRepo({ plan: "FREE" });

    const row = await repo.change("u1", "PRO", { userId: "u1", items: [] });

    expect(sql).toHaveLength(2);
    expect(sql[0]).toContain("FOR NO KEY UPDATE");
    expect(sql[1]).toContain("clock_timestamp()");
    expect(tx.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { plan: "PRO", planChangedAt: DB_NOW },
      }),
    );
    expect(tx.planChange.create).toHaveBeenCalledWith({
      data: {
        userId: "u1",
        fromPlan: "FREE",
        toPlan: "PRO",
        createdAt: DB_NOW,
      },
    });
    expect(row).toEqual({ plan: "PRO", planChangedAt: DB_NOW });
  });

  it("reads no clock and writes nothing for the current plan", async () => {
    const { repo, tx, sql } = makeRepo({ plan: "PRO" });

    await repo.change("u1", "PRO", { userId: "u1", items: [] });

    expect(sql).toHaveLength(1);
    expect(tx.user.update).not.toHaveBeenCalled();
    expect(tx.planChange.create).not.toHaveBeenCalled();
  });

  it("answers null when the account row is gone", async () => {
    const { repo, tx } = makeRepo(null);

    expect(
      await repo.change("u1", "PRO", { userId: "u1", items: [] }),
    ).toBeNull();
    expect(tx.user.update).not.toHaveBeenCalled();
  });
});
