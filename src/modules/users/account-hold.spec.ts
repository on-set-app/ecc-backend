import type { Prisma } from "@prisma/client";

import {
  clearAccountHold,
  holdAccountActivity,
  isRestorable,
  releaseAccountHold,
  releaseAt,
  releaseHeldActivity,
  restorableUntil,
} from "./account-hold";

// Update 5: the hold's statements, checked against a recording mock. The
// integration suite (account-deletion.spec.ts) runs them on Postgres.

type Tx = Record<string, Record<string, jest.Mock>>;

function makeTx(): Tx {
  const model = () => ({
    findMany: jest.fn().mockResolvedValue([]),
    updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    createMany: jest.fn().mockResolvedValue({ count: 0 }),
    deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
  });
  return {
    booking: model(),
    bookingAttention: model(),
    thread: model(),
    project: model(),
    role: model(),
    application: model(),
  };
}

const asTx = (tx: Tx) => tx as unknown as Prisma.TransactionClient;
const NOW = new Date("2027-01-01T12:00:00Z");

describe("restore window", () => {
  it("is thirty days from the deletion, with the release at day seven", () => {
    expect(restorableUntil(NOW).toISOString()).toBe("2027-01-31T12:00:00.000Z");
    expect(releaseAt(NOW).toISOString()).toBe("2027-01-08T12:00:00.000Z");
  });

  it.each([
    ["deleted a minute ago", new Date(NOW.getTime() - 60_000), null, true],
    [
      "deleted ten days ago (past the release)",
      new Date(NOW.getTime() - 10 * 86_400_000),
      null,
      true,
    ],
    [
      "deleted a minute short of 30 days",
      new Date(NOW.getTime() - 30 * 86_400_000 + 60_000),
      null,
      true,
    ],
    [
      "deleted exactly 30 days ago",
      new Date(NOW.getTime() - 30 * 86_400_000),
      null,
      false,
    ],
    ["erased", new Date(NOW.getTime() - 60_000), NOW, false],
    ["not deleted", null, null, false],
  ])("%s → restorable %s", (_l, deletedAt, erasedAt, expected) => {
    expect(isRestorable({ deletedAt, erasedAt }, NOW)).toBe(expected);
  });
});

describe("holdAccountActivity", () => {
  it("holds a talent's offers and open applications, flags confirmed days, closes threads — and withdraws nothing", async () => {
    const tx = makeTx();
    tx.booking.findMany.mockResolvedValue([{ id: "b-accepted" }]);

    await holdAccountActivity(
      asTx(tx),
      { userId: "u1", talentId: "t1", producerId: null },
      NOW,
    );

    expect(tx.booking.updateMany).toHaveBeenCalledWith({
      where: { status: "ISSUED", heldAt: null, OR: [{ talentId: "t1" }] },
      data: { heldAt: NOW },
    });
    expect(tx.bookingAttention.createMany).toHaveBeenCalledWith({
      data: [
        {
          bookingId: "b-accepted",
          reason: "ACCOUNT_DELETED",
          userId: "u1",
          createdAt: NOW,
        },
      ],
      skipDuplicates: true,
    });
    // One statement per conversation status, each remembering its own.
    expect(tx.thread.updateMany).toHaveBeenCalledTimes(3);
    expect(tx.thread.updateMany).toHaveBeenCalledWith({
      where: {
        closedAt: null,
        conversationStatus: "CONFIRMED",
        OR: [{ talentId: "t1" }],
      },
      data: {
        closedAt: NOW,
        heldAt: NOW,
        heldFromStatus: "CONFIRMED",
        conversationStatus: "ARCHIVED",
      },
    });
    expect(tx.application.updateMany).toHaveBeenCalledWith({
      where: {
        talentId: "t1",
        status: { in: ["SUBMITTED", "SHORTLISTED"] },
        heldAt: null,
      },
      data: { heldAt: NOW },
    });
    // No status changes anywhere: nothing is withdrawn or cancelled.
    for (const m of Object.values(tx)) {
      for (const call of m.updateMany.mock.calls) {
        expect(call[0].data.status).toBeUndefined();
      }
    }
    expect(tx.project.updateMany).not.toHaveBeenCalled();
  });

  it("closes a producer's live projects remembering each status, and their open roles", async () => {
    const tx = makeTx();
    tx.project.findMany.mockImplementation(({ where }) =>
      Promise.resolve(where.status === "PUBLISHED" ? [{ id: "p-live" }] : []),
    );

    await holdAccountActivity(
      asTx(tx),
      { userId: "u2", talentId: null, producerId: "pr1" },
      NOW,
    );

    expect(tx.project.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.project.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["p-live"] }, status: "PUBLISHED" },
      data: {
        status: "CLOSED",
        closedAt: NOW,
        heldAt: NOW,
        heldFromStatus: "PUBLISHED",
      },
    });
    expect(tx.role.updateMany).toHaveBeenCalledWith({
      where: { projectId: { in: ["p-live"] }, closedAt: null },
      data: { closedAt: NOW, heldAt: NOW },
    });
    expect(tx.application.updateMany).not.toHaveBeenCalled();
  });

  it("does nothing for an account with no profile", async () => {
    const tx = makeTx();
    await holdAccountActivity(
      asTx(tx),
      { userId: "u3", talentId: null, producerId: null },
      NOW,
    );
    for (const m of Object.values(tx)) {
      expect(m.updateMany).not.toHaveBeenCalled();
    }
  });
});

describe("releaseAccountHold", () => {
  const person = (deletedAt: Date | null) => ({ user: { deletedAt } });

  it("reverses only rows stamped with this deletion's instant", async () => {
    const tx = makeTx();
    tx.booking.findMany.mockResolvedValue([
      {
        id: "b1",
        talentId: "t1",
        talent: person(NOW),
        producer: person(null),
      },
    ]);
    tx.thread.findMany.mockResolvedValue([
      {
        id: "th1",
        talentId: "t1",
        producerId: "pr9",
        heldFromStatus: "CONFIRMED",
        talent: { blockedProducers: [], user: { deletedAt: NOW } },
        producer: person(null),
      },
    ]);

    await releaseAccountHold(
      asTx(tx),
      { userId: "u1", talentId: "t1", producerId: null },
      NOW,
    );

    expect(tx.booking.findMany.mock.calls[0][0].where).toEqual({
      heldAt: NOW,
      OR: [{ talentId: "t1" }],
    });
    expect(tx.booking.updateMany).toHaveBeenCalledWith({
      where: { id: "b1", heldAt: NOW },
      data: { heldAt: null },
    });
    expect(tx.bookingAttention.deleteMany).toHaveBeenCalledWith({
      where: {
        userId: "u1",
        reason: "ACCOUNT_DELETED",
        createdAt: NOW,
        resolvedAt: null,
      },
    });
    expect(tx.thread.updateMany).toHaveBeenCalledWith({
      where: { id: "th1", heldAt: NOW },
      data: {
        closedAt: null,
        heldAt: null,
        heldFromStatus: null,
        conversationStatus: "CONFIRMED",
      },
    });
    expect(tx.application.updateMany).toHaveBeenCalledWith({
      where: { talentId: "t1", heldAt: NOW },
      data: { heldAt: null },
    });
  });

  it("keeps a thread closed when the talent has since blocked the producer", async () => {
    const tx = makeTx();
    tx.thread.findMany.mockResolvedValue([
      {
        id: "th1",
        talentId: "t1",
        producerId: "pr9",
        heldFromStatus: "PENDING",
        talent: { blockedProducers: ["pr9"], user: { deletedAt: NOW } },
        producer: person(null),
      },
    ]);

    await releaseAccountHold(
      asTx(tx),
      { userId: "u1", talentId: "t1", producerId: null },
      NOW,
    );

    expect(tx.thread.updateMany).toHaveBeenCalledWith({
      where: { id: "th1", heldAt: NOW },
      data: { heldAt: null, heldFromStatus: null },
    });
  });

  it("leaves an offer or a thread held under the other side's deletion when they deleted too", async () => {
    const tx = makeTx();
    const otherDeletedAt = new Date("2027-01-02T00:00:00Z");
    tx.booking.findMany.mockResolvedValue([
      {
        id: "b1",
        talentId: "t1",
        talent: person(NOW),
        producer: person(otherDeletedAt),
      },
    ]);
    tx.thread.findMany.mockResolvedValue([
      {
        id: "th1",
        talentId: "t1",
        producerId: "pr9",
        heldFromStatus: "PENDING",
        talent: { blockedProducers: [], user: { deletedAt: NOW } },
        producer: person(otherDeletedAt),
      },
    ]);

    await releaseAccountHold(
      asTx(tx),
      { userId: "u1", talentId: "t1", producerId: null },
      NOW,
    );

    expect(tx.booking.updateMany).toHaveBeenCalledWith({
      where: { id: "b1", heldAt: NOW },
      data: { heldAt: otherDeletedAt },
    });
    expect(tx.thread.updateMany).toHaveBeenCalledWith({
      where: { id: "th1", heldAt: NOW },
      data: { heldAt: otherDeletedAt },
    });
  });

  it("reopens a producer's projects at the status each had, and their roles", async () => {
    const tx = makeTx();
    await releaseAccountHold(
      asTx(tx),
      { userId: "u2", talentId: null, producerId: "pr1" },
      NOW,
    );
    expect(tx.project.updateMany).toHaveBeenCalledWith({
      where: { producerId: "pr1", heldAt: NOW, heldFromStatus: "PUBLISHED" },
      data: {
        status: "PUBLISHED",
        closedAt: null,
        heldAt: null,
        heldFromStatus: null,
      },
    });
    expect(tx.project.updateMany).toHaveBeenCalledWith({
      where: {
        producerId: "pr1",
        heldAt: NOW,
        heldFromStatus: "PENDING_REVIEW",
      },
      data: {
        status: "PENDING_REVIEW",
        closedAt: null,
        heldAt: null,
        heldFromStatus: null,
      },
    });
    expect(tx.role.updateMany).toHaveBeenCalledWith({
      where: { heldAt: NOW, project: { producerId: "pr1" } },
      data: { closedAt: null, heldAt: null },
    });
  });
});

describe("releaseHeldActivity (day 7)", () => {
  const LOCKED = new Date("2026-12-25T12:00:00Z");

  it("ends only the offers and applications stamped with this deletion, and tells the producer of each withdrawal", async () => {
    const tx = makeTx();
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
    tx.booking.findMany.mockResolvedValue([
      {
        id: "b1",
        applicationId: "a2",
        roleId: "r1",
        talentId: "t1",
        producerId: "pr1",
        talent: { displayName: "Mona", userId: "u1" },
        producer: { companyName: "Studio", userId: "u9" },
        role: { title: "Lead", project: { title: "Film" } },
      },
    ]);

    const events = await releaseHeldActivity(
      asTx(tx),
      { userId: "u1", talentId: "t1", producerId: null },
      LOCKED,
      NOW,
    );

    expect(tx.booking.findMany.mock.calls[0][0].where).toEqual({
      heldAt: LOCKED,
      status: "ISSUED",
      OR: [{ talentId: "t1" }],
    });
    expect(tx.booking.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["b1"] }, status: "ISSUED" },
      data: {
        status: "CANCELLED",
        cancelledAt: NOW,
        cancelReasonCode: "SYSTEM",
        heldAt: null,
      },
    });
    expect(tx.application.findMany.mock.calls[0][0].where).toEqual({
      heldAt: LOCKED,
      talentId: "t1",
      status: { in: ["SUBMITTED", "SHORTLISTED"] },
    });
    expect(tx.application.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["a1"] },
        status: { in: ["SUBMITTED", "SHORTLISTED"] },
      },
      data: { status: "WITHDRAWN", heldAt: null },
    });
    // A talent who left: the producer hears of the withdrawal only.
    expect(events.bookingsCancelled).toEqual([]);
    expect(events.applicationsWithdrawn).toEqual([
      expect.objectContaining({
        applicationId: "a1",
        recipientUserId: "u9",
      }),
    ]);
    // Nothing else is touched at day 7.
    for (const model of ["thread", "project", "role", "bookingAttention"]) {
      for (const fn of ["updateMany", "deleteMany", "createMany"]) {
        expect(tx[model][fn]).not.toHaveBeenCalled();
      }
    }
  });

  it("tells the talent of a cancelled offer when the producer is the one who left", async () => {
    const tx = makeTx();
    tx.booking.findMany.mockResolvedValue([
      {
        id: "b1",
        applicationId: "a2",
        roleId: "r1",
        talentId: "t7",
        producerId: "pr1",
        talent: { displayName: "Mona", userId: "u7" },
        producer: { companyName: "Studio", userId: "u1" },
        role: { title: "Lead", project: { title: "Film" } },
      },
    ]);

    const events = await releaseHeldActivity(
      asTx(tx),
      { userId: "u1", talentId: null, producerId: "pr1" },
      LOCKED,
      NOW,
    );

    expect(events.bookingsCancelled).toEqual([
      expect.objectContaining({ bookingId: "b1", recipientUserId: "u7" }),
    ]);
    expect(events.applicationsWithdrawn).toEqual([]);
    expect(tx.application.findMany).not.toHaveBeenCalled();
  });
});

describe("releaseAccountHold after the day-7 release", () => {
  const RELEASED = new Date("2027-01-08T12:20:00Z");
  const thread = (
    id: string,
    application: {
      status: string;
      bookings: {
        status: string;
        acceptedAt: Date | null;
        cancelledAt: Date | null;
      }[];
    },
  ) => ({
    id,
    talentId: "t1",
    producerId: "pr9",
    heldFromStatus: "PENDING",
    talent: { blockedProducers: [], user: { deletedAt: NOW } },
    producer: { user: { deletedAt: null } },
    application,
  });

  it("leaves a withdrawn application's thread closed, an ended offer's thread open and PENDING, and reopens the rest", async () => {
    const tx = makeTx();
    tx.thread.findMany.mockResolvedValue([
      thread("th-withdrawn", { status: "WITHDRAWN", bookings: [] }),
      thread("th-offer", {
        status: "SHORTLISTED",
        bookings: [
          { status: "CANCELLED", acceptedAt: null, cancelledAt: RELEASED },
        ],
      }),
      {
        ...thread("th-booked", {
          status: "BOOKED",
          bookings: [
            { status: "ACCEPTED", acceptedAt: NOW, cancelledAt: null },
          ],
        }),
        heldFromStatus: "CONFIRMED",
      },
    ]);

    await releaseAccountHold(
      asTx(tx),
      { userId: "u1", talentId: "t1", producerId: null },
      NOW,
      RELEASED,
    );

    expect(tx.thread.updateMany).toHaveBeenCalledWith({
      where: { id: "th-withdrawn", heldAt: NOW },
      data: {
        heldAt: null,
        heldFromStatus: null,
        conversationStatus: "ARCHIVED",
      },
    });
    expect(tx.thread.updateMany).toHaveBeenCalledWith({
      where: { id: "th-offer", heldAt: NOW },
      data: {
        closedAt: null,
        heldAt: null,
        heldFromStatus: null,
        conversationStatus: "PENDING",
      },
    });
    expect(tx.thread.updateMany).toHaveBeenCalledWith({
      where: { id: "th-booked", heldAt: NOW },
      data: {
        closedAt: null,
        heldAt: null,
        heldFromStatus: null,
        conversationStatus: "CONFIRMED",
      },
    });
  });

  it("does not treat an offer cancelled at another moment as ended by the release", async () => {
    const tx = makeTx();
    tx.thread.findMany.mockResolvedValue([
      {
        ...thread("th1", {
          status: "SHORTLISTED",
          bookings: [
            {
              status: "CANCELLED",
              acceptedAt: null,
              cancelledAt: new Date("2026-12-20T00:00:00Z"),
            },
          ],
        }),
        heldFromStatus: "PENDING",
      },
    ]);

    await releaseAccountHold(
      asTx(tx),
      { userId: "u1", talentId: "t1", producerId: null },
      NOW,
      RELEASED,
    );

    expect(tx.thread.updateMany).toHaveBeenCalledWith({
      where: { id: "th1", heldAt: NOW },
      data: {
        closedAt: null,
        heldAt: null,
        heldFromStatus: null,
        conversationStatus: "PENDING",
      },
    });
  });
});

describe("clearAccountHold", () => {
  it("drops every hold marker of the account (the erase's last word)", async () => {
    const tx = makeTx();
    await clearAccountHold(asTx(tx), {
      userId: "u1",
      talentId: "t1",
      producerId: "pr1",
    });
    expect(tx.booking.updateMany).toHaveBeenCalledWith({
      where: {
        heldAt: { not: null },
        OR: [{ talentId: "t1" }, { producerId: "pr1" }],
      },
      data: { heldAt: null },
    });
    expect(tx.application.updateMany).toHaveBeenCalledWith({
      where: { talentId: "t1", heldAt: { not: null } },
      data: { heldAt: null },
    });
    expect(tx.project.updateMany).toHaveBeenCalledWith({
      where: { producerId: "pr1", heldAt: { not: null } },
      data: { heldAt: null, heldFromStatus: null },
    });
  });
});
