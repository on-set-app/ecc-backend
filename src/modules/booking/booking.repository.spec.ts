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

// =============================================================================
// Talent profile phase (B4): completion recomputes readiness, which writes the
// talent row, so it locks the talent row BEFORE the Application, the order a
// block takes. The other order deadlocks against a block of the same pair.
// =============================================================================

describe("BookingRepository.completeInTransaction — lock order (B4)", () => {
  /** The table a raw row lock names (tagged template or Prisma.sql). */
  function lockedTable(sql: unknown): string {
    const parts = (sql as { strings?: readonly string[] }).strings ?? sql;
    const text = Array.isArray(parts) ? parts.join("?") : String(parts);
    return /FROM "(\w+)"/.exec(text)?.[1] ?? text;
  }

  it("locks the talent row, then the Application, then moves the booking", async () => {
    const order: string[] = [];
    const $queryRaw = jest.fn(async (sql: unknown) => {
      order.push(`lock:${lockedTable(sql)}`);
      return [{ status: "BOOKED" }];
    });
    const tx = {
      $queryRaw,
      talentProfile: {
        count: jest.fn().mockResolvedValue(0),
        findUnique: jest.fn().mockResolvedValue(null),
        update: jest.fn(),
      },
      booking: {
        updateMany: jest.fn(async () => {
          order.push("move");
          return { count: 1 };
        }),
        findUniqueOrThrow: jest.fn().mockResolvedValue({ id: "b1" }),
      },
    };
    const prisma = {
      $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    };
    const repo = new BookingRepository(prisma as unknown as PrismaService);

    await repo.completeInTransaction("b1", "a1", {
      talentId: "t1",
      producerId: "p1",
    });

    // The readiness sync re-locks the talent row (re-entrant) after the move.
    expect(order.slice(0, 3)).toEqual([
      "lock:TalentProfile",
      "lock:Application",
      "move",
    ]);
  });
});
