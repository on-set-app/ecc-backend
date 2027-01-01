import type { Prisma } from "@prisma/client";

import {
  clearAccountHold,
  holdAccountActivity,
  isRestorable,
  releaseAccountHold,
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
  it("is seven days from the deletion", () => {
    expect(restorableUntil(NOW).toISOString()).toBe("2027-01-08T12:00:00.000Z");
  });

  it.each([
    ["deleted a minute ago", new Date(NOW.getTime() - 60_000), null, true],
    [
      "deleted a minute short of the week",
      new Date(NOW.getTime() - 7 * 86_400_000 + 60_000),
      null,
      true,
    ],
    [
      "deleted exactly a week ago",
      new Date(NOW.getTime() - 7 * 86_400_000),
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
