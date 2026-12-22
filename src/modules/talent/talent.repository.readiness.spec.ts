import { Prisma } from "@prisma/client";

import type { PrismaService } from "../../infra/prisma/prisma.service";

import { TalentRepository, type TalentSearchFilter } from "./talent.repository";

// =============================================================================
// Talent profile phase (B4) — the ready-first search below the service:
//   - the two readiness groups are the same base WHERE with `has` (@>) and
//     NOT `has` (NOT @>) on readyTabs, so no row is in both;
//   - searchSnapshot reads on the transaction's own client, in one read-only
//     REPEATABLE READ transaction with the block / bulk-transition limits.
// =============================================================================

const FILTER: TalentSearchFilter = {
  category: "ACTOR",
  limit: 2,
  requestingProducerId: "p1",
  producerVerified: false,
  minors: { switchOn: false, verifiedProducer: false },
};

function makeDelegate() {
  return { findMany: jest.fn().mockResolvedValue([]) };
}

describe("TalentRepository.search — readiness groups (B4)", () => {
  it("splits on readyTabs with complementary filters over the same base", async () => {
    const talentProfile = makeDelegate();
    const repo = new TalentRepository({
      talentProfile,
    } as unknown as PrismaService);
    const after = {
      lastActiveAt: new Date("2026-12-01T00:00:00.000Z"),
      id: "cmb4readyfirst0000000001",
    };

    await repo.search({
      ...FILTER,
      readiness: { tab: "ACTING", ready: true, after },
    });
    await repo.search({
      ...FILTER,
      readiness: { tab: "ACTING", ready: false, after },
    });

    type Where = { AND: [unknown, { AND: unknown[] }] };
    const [ready, notReady] = talentProfile.findMany.mock.calls.map(
      (call) => (call[0] as { where: Where }).where,
    );
    // The same base WHERE (facets, visibility, blocks) on both sides.
    expect(notReady!.AND[0]).toEqual(ready!.AND[0]);
    const has = { readyTabs: { has: "ACTING" } };
    expect(ready!.AND[1].AND[0]).toEqual(has);
    expect(notReady!.AND[1].AND[0]).toEqual({ NOT: has });
    // The same keyset bound on both sides.
    expect(notReady!.AND[1].AND.slice(1)).toEqual(ready!.AND[1].AND.slice(1));
  });
});

describe("TalentRepository.searchSnapshot (B4)", () => {
  it("reads on the transaction's client, read only, with the shared limits", async () => {
    const outside = makeDelegate();
    const inside = makeDelegate();
    const order: string[] = [];
    const tx = {
      talentProfile: inside,
      $executeRaw: jest.fn(async (sql: TemplateStringsArray) => {
        order.push(sql.join("?").trim());
        return 0;
      }),
    };
    inside.findMany.mockImplementation(async () => {
      order.push("read");
      return [];
    });
    const $transaction = jest.fn(
      async (fn: (client: typeof tx) => unknown, _opts: unknown) => fn(tx),
    );
    const repo = new TalentRepository({
      talentProfile: outside,
      $transaction,
    } as unknown as PrismaService);

    await repo.searchSnapshot(async (search) => {
      await search({ ...FILTER, readiness: { tab: "ACTING", ready: true } });
      await search({ ...FILTER, readiness: { tab: "ACTING", ready: false } });
    });

    expect(inside.findMany).toHaveBeenCalledTimes(2);
    expect(outside.findMany).not.toHaveBeenCalled();
    expect(order).toEqual(["SET TRANSACTION READ ONLY", "read", "read"]);
    expect($transaction).toHaveBeenCalledTimes(1);
    expect($transaction.mock.calls[0]![1]).toEqual({
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      timeout: 15_000,
      maxWait: 5_000,
    });
  });
});
