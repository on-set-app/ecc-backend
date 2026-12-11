import type { PrismaService } from "../../infra/prisma/prisma.service";

import { HubRepository } from "./hub.repository";

// =============================================================================
// Upcoming-shoot candidates. `shootStart >= now` dropped a shoot that started
// earlier today, every RANGE shoot already under way, and every DAYS project
// whose first listed day had passed. The candidate set is now "not ended":
// the last shoot day (shootEnd) is today or later in Cairo.
// =============================================================================

describe("HubRepository.findUpcomingShoots", () => {
  it("keeps every ACCEPTED shoot whose last day is today or later (Cairo)", async () => {
    const prisma = { booking: { findMany: jest.fn().mockResolvedValue([]) } };
    const repo = new HubRepository(prisma as unknown as PrismaService);
    // 2026-09-10T09:00Z — 12:00 on the 10th in Cairo (UTC+3).
    await repo.findUpcomingShoots("t1", new Date("2026-09-10T09:00:00.000Z"));

    const args = prisma.booking.findMany.mock.calls[0][0];
    const todayStart = new Date("2026-09-09T21:00:00.000Z");
    expect(args.where.talentId).toBe("t1");
    expect(args.where.status).toBe("ACCEPTED");
    expect(args.where.role.project.deletedAt).toBeNull();
    expect(args.where.role.project.OR).toEqual([
      { shootEnd: { gte: todayStart } },
      { shootEnd: null, shootStart: { gte: todayStart } },
    ]);
    expect(args.orderBy).toEqual({ role: { project: { shootStart: "asc" } } });
    expect(args.take).toBeGreaterThan(1);
  });
});

describe("HubRepository.findNextDeadline", () => {
  it("keeps a saved call whose apply deadline is today in Cairo (round 4, G)", async () => {
    const prisma = {
      savedRole: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    const repo = new HubRepository(prisma as unknown as PrismaService);
    // 2026-09-10T09:00Z — 12:00 on the 10th in Cairo (UTC+3).
    await repo.findNextDeadline("t1", new Date("2026-09-10T09:00:00.000Z"));

    const args = prisma.savedRole.findFirst.mock.calls[0][0];
    expect(args.where.role.project.applyDeadline).toEqual({
      gte: new Date("2026-09-09T21:00:00.000Z"),
    });
  });
});
