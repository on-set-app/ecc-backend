import type { PrismaService } from "../../infra/prisma/prisma.service";

import { BookingRepository } from "./booking.repository";

// =============================================================================
// Auto-complete sweep cutoff. The grace window starts when the shoot ENDS —
// the end of its last day in Cairo — not at the T00:00Z instant shootEnd is
// stored at, which would start the clock a whole day early.
// =============================================================================

describe("BookingRepository.findEligibleForAutoComplete", () => {
  afterEach(() => jest.useRealTimers());

  it("counts the grace window in whole Cairo days from the end of the last shoot day", async () => {
    // 2026-07-22T03:00Z — 06:00 on the 22nd in Cairo, around the sweep.
    jest.useFakeTimers({ now: new Date("2026-07-22T03:00:00.000Z") });
    const prisma = { booking: { findMany: jest.fn().mockResolvedValue([]) } };
    const repo = new BookingRepository(prisma as unknown as PrismaService);

    await repo.findEligibleForAutoComplete(7);

    const project = prisma.booking.findMany.mock.calls[0][0].where.role.project;
    // Last day ≤ 2026-07-14 (ended at the start of the 15th, 7 days ago):
    // shootEnd < start of the 15th in Cairo = 2026-07-14T21:00Z.
    expect(project.shootEnd).toEqual({
      not: null,
      lt: new Date("2026-07-14T21:00:00.000Z"),
    });
  });
});
