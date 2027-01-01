import type { EventEmitter2 } from "@nestjs/event-emitter";

import { Events } from "@shared";

import type { PrismaService } from "../../infra/prisma/prisma.service";
import { AccountReleaseService } from "./account-release.service";

// Update 5: the day-7 release's due query, its guard and its events. The
// integration suite (account-deletion.spec.ts) runs it on Postgres.

const NOW = new Date("2027-01-10T12:20:00.000Z");
const DELETED_AT = new Date("2027-01-02T09:00:00.000Z");

function build() {
  const tx = {
    user: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    booking: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn(),
    },
    application: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn(),
    },
  };
  const prisma = {
    user: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: "u1",
          deletedAt: DELETED_AT,
          talentProfile: { id: "t1" },
          producerProfile: null,
        },
      ]),
    },
    $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const events = { emitAsync: jest.fn().mockResolvedValue([]) };
  const service = new AccountReleaseService(
    prisma as unknown as PrismaService,
    events as unknown as EventEmitter2,
  );
  return { service, prisma, tx, events };
}

describe("AccountReleaseService.releaseDueHolds", () => {
  it("looks for accounts deleted at least 7 days ago, not erased, not yet released, never admins, oldest first — with no switch", async () => {
    const { service, prisma } = build();
    prisma.user.findMany.mockResolvedValue([]);
    expect(await service.releaseDueHolds(NOW, 5)).toBe(0);
    expect(prisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          deletedAt: { not: null, lte: new Date("2027-01-03T12:20:00.000Z") },
          erasedAt: null,
          holdReleasedAt: null,
          role: { not: "ADMIN" },
        },
        orderBy: { deletedAt: "asc" },
        take: 5,
      }),
    );
  });

  it("stamps holdReleasedAt keyed on the deletion's instant, then ends only that deletion's held rows", async () => {
    const { service, tx } = build();
    expect(await service.releaseDueHolds(NOW)).toBe(1);
    expect(tx.user.updateMany).toHaveBeenCalledWith({
      where: {
        id: "u1",
        deletedAt: DELETED_AT,
        erasedAt: null,
        holdReleasedAt: null,
      },
      data: { holdReleasedAt: NOW },
    });
    expect(tx.booking.findMany.mock.calls[0][0].where).toMatchObject({
      heldAt: DELETED_AT,
      status: "ISSUED",
    });
    expect(tx.application.findMany.mock.calls[0][0].where).toMatchObject({
      heldAt: DELETED_AT,
      talentId: "t1",
    });
  });

  it("does nothing (and tells nobody) when the account was restored or released meanwhile", async () => {
    const { service, tx, events } = build();
    tx.user.updateMany.mockResolvedValue({ count: 0 });
    expect(await service.releaseDueHolds(NOW)).toBe(0);
    expect(tx.booking.findMany).not.toHaveBeenCalled();
    expect(tx.application.findMany).not.toHaveBeenCalled();
    expect(events.emitAsync).not.toHaveBeenCalled();
  });

  it("tells the producer after the commit", async () => {
    const { service, tx, events } = build();
    tx.application.findMany.mockResolvedValue([
      {
        id: "a1",
        talentId: "t1",
        talent: { displayName: "Mona", userId: "u1" },
        role: {
          id: "r1",
          title: "Lead",
          project: {
            title: "Film",
            producer: { id: "pr1", companyName: "Studio", userId: "u9" },
          },
        },
      },
    ]);
    await service.releaseDueHolds(NOW);
    expect(events.emitAsync).toHaveBeenCalledWith(
      Events.ApplicationWithdrawn,
      expect.objectContaining({ applicationId: "a1", recipientUserId: "u9" }),
    );
  });

  it("logs a failed account and goes on with the next", async () => {
    const { service, prisma } = build();
    prisma.user.findMany.mockResolvedValue([
      {
        id: "u1",
        deletedAt: DELETED_AT,
        talentProfile: null,
        producerProfile: null,
      },
      {
        id: "u2",
        deletedAt: DELETED_AT,
        talentProfile: null,
        producerProfile: null,
      },
    ]);
    prisma.$transaction
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce({
        bookingsCancelled: [],
        applicationsWithdrawn: [],
      });
    expect(await service.releaseDueHolds(NOW)).toBe(1);
  });
});
