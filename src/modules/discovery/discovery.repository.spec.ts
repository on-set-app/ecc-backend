import type { PrismaService } from "../../infra/prisma/prisma.service";

import { DiscoveryRepository } from "./discovery.repository";

// =============================================================================
// The feed hides ended shoots between hourly sweeps. "Ended" is the end of
// the last shoot day in Cairo, not the T00:00Z instant shootEnd is stored at
// — a role must stay listed (and appliable) throughout its last shoot day.
// =============================================================================

describe("DiscoveryRepository — ended-shoot filter", () => {
  afterEach(() => jest.useRealTimers());

  it("keeps a role whose last shoot day is today in Cairo", async () => {
    // 2026-07-15T20:30Z is 23:30 on the 15th in Cairo (UTC+3).
    jest.useFakeTimers({ now: new Date("2026-07-15T20:30:00.000Z") });
    const prisma = { role: { findMany: jest.fn().mockResolvedValue([]) } };
    const repo = new DiscoveryRepository(prisma as unknown as PrismaService);

    await repo.listOpen({ limit: 10 });

    const where = prisma.role.findMany.mock.calls[0][0].where;
    expect(where.project.AND).toContainEqual({
      OR: [
        { shootEnd: null },
        // ended ⇔ shootEnd < start of today (Cairo) — so listed ⇔ shootEnd ≥ it.
        { shootEnd: { gte: new Date("2026-07-14T21:00:00.000Z") } },
      ],
    });
  });
});
