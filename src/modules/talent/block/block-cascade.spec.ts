import type { Prisma } from "@prisma/client";

import { runBlockCascade } from "./block-cascade";

// Unit view of the cascade's order, guards and counting. The real writes and
// the rollback are covered end to end in test/integration/talent-block.spec.

const NOW = new Date("2026-12-16T10:00:00.000Z");
const ARGS = { talentId: "t1", producerId: "p1", now: NOW };

const project = (id: string, title = `Project ${id}`) => ({
  role: { project: { id, title } },
});

function makeTx() {
  const calls: string[] = [];
  const track =
    (name: string, value: unknown) =>
    (..._args: unknown[]): Promise<unknown> => {
      calls.push(name);
      return Promise.resolve(value);
    };
  const tx = {
    $queryRaw: jest.fn(track("lock", [])),
    booking: {
      findMany: jest.fn(track("booking.findMany", [])),
      updateMany: jest.fn(track("booking.updateMany", { count: 1 })),
    },
    application: {
      findMany: jest.fn(track("application.findMany", [])),
      updateMany: jest.fn(track("application.updateMany", { count: 1 })),
      update: jest.fn(track("application.update", {})),
    },
    tapeRequest: {
      findMany: jest.fn(track("tapeRequest.findMany", [])),
      updateMany: jest.fn(track("tapeRequest.updateMany", { count: 1 })),
    },
    invitation: {
      findMany: jest.fn(track("invitation.findMany", [])),
      updateMany: jest.fn(track("invitation.updateMany", { count: 1 })),
    },
    thread: {
      updateMany: jest.fn(track("thread.updateMany", { count: 0 })),
    },
  };
  return { tx, calls, client: tx as unknown as Prisma.TransactionClient };
}

describe("runBlockCascade", () => {
  it("locks the pair's roles and applications first, then offers before withdrawals", async () => {
    const { client, calls } = makeTx();
    await runBlockCascade(client, ARGS);
    expect(calls).toEqual([
      "lock", // roles FOR KEY SHARE
      "lock", // applications FOR UPDATE
      "booking.findMany",
      "booking.findMany",
      "application.findMany",
      "tapeRequest.findMany",
      "invitation.findMany",
      "thread.updateMany",
    ]);
  });

  it("declines ISSUED offers from the producer and bumps declinedBookingCount", async () => {
    const { tx, client } = makeTx();
    tx.booking.findMany.mockResolvedValueOnce([
      { id: "b1", applicationId: "a1", ...project("pr1") },
    ]);
    const result = await runBlockCascade(client, ARGS);
    expect(tx.booking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { talentId: "t1", producerId: "p1", status: "ISSUED" },
      }),
    );
    expect(tx.booking.updateMany).toHaveBeenCalledWith({
      where: { id: "b1", status: "ISSUED" },
      data: { status: "DECLINED", declinedAt: NOW, declineReason: null },
    });
    expect(tx.application.update).toHaveBeenCalledWith({
      where: { id: "a1" },
      data: { declinedBookingCount: { increment: 1 } },
    });
    expect(result.declinedBookings).toBe(1);
  });

  it("cancels ACCEPTED bookings whose shoot has not ended, reason BLOCKED, through the cancel write", async () => {
    const { tx, client } = makeTx();
    tx.booking.findMany
      .mockResolvedValueOnce([]) // no ISSUED offers
      .mockResolvedValueOnce([
        {
          id: "b2",
          applicationId: "a2",
          role: { title: "Lead", project: { id: "pr2", title: "Nile Ad" } },
        },
      ]);
    const result = await runBlockCascade(client, ARGS);
    expect(tx.booking.findMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: {
          talentId: "t1",
          producerId: "p1",
          status: "ACCEPTED",
          role: {
            project: {
              // 2026-12-16 in Cairo starts at 2026-12-15T22:00Z.
              OR: [
                { shootEnd: { gte: new Date("2026-12-15T22:00:00.000Z") } },
                {
                  shootEnd: null,
                  shootStart: { gte: new Date("2026-12-15T22:00:00.000Z") },
                },
                { shootEnd: null, shootStart: null },
              ],
            },
          },
        },
      }),
    );
    expect(tx.booking.updateMany).toHaveBeenCalledWith({
      where: { id: "b2", status: "ACCEPTED" },
      data: {
        status: "CANCELLED",
        cancelledAt: NOW,
        cancellationReason: null,
        cancelReasonCode: "BLOCKED",
      },
    });
    // The producer cancel's own side effect: BOOKED → SHORTLISTED.
    expect(tx.application.update).toHaveBeenCalledWith({
      where: { id: "a2" },
      data: {
        cancelledBookingCount: { increment: 1 },
        status: "SHORTLISTED",
      },
    });
    expect(result.cancelledBookings).toEqual([
      {
        bookingId: "b2",
        applicationId: "a2",
        roleTitle: "Lead",
        projectId: "pr2",
        projectTitle: "Nile Ad",
      },
    ]);
  });

  it("counts a cancelled booking's application as cancelled, not withdrawn", async () => {
    const { tx, client } = makeTx();
    tx.booking.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([
      {
        id: "b2",
        applicationId: "a2",
        role: { title: "Lead", project: { id: "pr2", title: "Nile Ad" } },
      },
    ]);
    tx.application.findMany.mockResolvedValueOnce([
      { id: "a2", ...project("pr2") },
      { id: "a3", ...project("pr3") },
    ]);
    const result = await runBlockCascade(client, ARGS);
    expect(result.cancelledBookings).toHaveLength(1);
    expect(result.withdrawnApplications).toBe(1);
  });

  it("does not count a booking another write already moved", async () => {
    const { tx, client } = makeTx();
    tx.booking.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([
      {
        id: "b2",
        applicationId: "a2",
        role: { title: "Lead", project: { id: "pr2", title: "Nile Ad" } },
      },
    ]);
    tx.booking.updateMany.mockResolvedValueOnce({ count: 0 });
    const result = await runBlockCascade(client, ARGS);
    expect(result.cancelledBookings).toEqual([]);
    expect(tx.application.update).not.toHaveBeenCalled();
  });

  it("withdraws SUBMITTED/SHORTLISTED applications on the producer's projects", async () => {
    const { tx, client } = makeTx();
    tx.application.findMany.mockResolvedValueOnce([
      { id: "a1", ...project("pr1") },
      { id: "a2", ...project("pr2") },
    ]);
    const result = await runBlockCascade(client, ARGS);
    expect(tx.application.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          talentId: "t1",
          status: { in: ["SUBMITTED", "SHORTLISTED"] },
          role: { project: { producerId: "p1" } },
        },
      }),
    );
    expect(tx.application.updateMany).toHaveBeenCalledWith({
      where: { id: "a1", status: { in: ["SUBMITTED", "SHORTLISTED"] } },
      data: { status: "WITHDRAWN" },
    });
    expect(result.withdrawnApplications).toBe(2);
  });

  it("declines REQUESTED tape requests and PENDING invitations from the producer", async () => {
    const { tx, client } = makeTx();
    tx.tapeRequest.findMany.mockResolvedValueOnce([
      { id: "tr1", application: project("pr1") },
    ]);
    tx.invitation.findMany.mockResolvedValueOnce([
      { id: "i1", ...project("pr3") },
    ]);
    const result = await runBlockCascade(client, ARGS);
    expect(tx.tapeRequest.updateMany).toHaveBeenCalledWith({
      where: { id: "tr1", status: "REQUESTED" },
      data: { status: "DECLINED", declinedAt: NOW, declineReason: null },
    });
    expect(tx.invitation.updateMany).toHaveBeenCalledWith({
      where: { id: "i1", status: "PENDING" },
      data: { status: "DECLINED", respondedAt: NOW },
    });
    expect(result.declinedTapeRequests).toBe(1);
    expect(result.declinedInvitations).toBe(1);
  });

  it("closes every open thread between the pair, the way closeThread does", async () => {
    const { tx, client } = makeTx();
    tx.thread.updateMany.mockResolvedValueOnce({ count: 2 });
    const result = await runBlockCascade(client, ARGS);
    expect(tx.thread.updateMany).toHaveBeenCalledWith({
      where: { talentId: "t1", producerId: "p1", closedAt: null },
      data: { closedAt: NOW, conversationStatus: "ARCHIVED" },
    });
    expect(result.closedThreads).toBe(2);
  });

  it("counts only rows its guarded write actually moved", async () => {
    const { tx, client } = makeTx();
    tx.invitation.findMany.mockResolvedValueOnce([
      { id: "i1", ...project("pr1") },
      { id: "i2", ...project("pr2") },
    ]);
    // i1 was answered between the read and the write.
    tx.invitation.updateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 });
    const result = await runBlockCascade(client, ARGS);
    expect(result.declinedInvitations).toBe(1);
    expect(result.affectedProjects).toEqual([
      { projectId: "pr2", projectTitle: "Project pr2" },
    ]);
  });

  it("lists each affected project once, in first-seen order", async () => {
    const { tx, client } = makeTx();
    tx.booking.findMany.mockResolvedValueOnce([
      { id: "b1", applicationId: "a1", ...project("pr1", "Cairo Nights") },
    ]);
    tx.application.findMany.mockResolvedValueOnce([
      { id: "a1", ...project("pr1", "Cairo Nights") },
      { id: "a2", ...project("pr2", "Nile Ad") },
    ]);
    tx.invitation.findMany.mockResolvedValueOnce([
      { id: "i1", ...project("pr2", "Nile Ad") },
    ]);
    const result = await runBlockCascade(client, ARGS);
    expect(result.affectedProjects).toEqual([
      { projectId: "pr1", projectTitle: "Cairo Nights" },
      { projectId: "pr2", projectTitle: "Nile Ad" },
    ]);
  });

  it("does not count a project whose only change is a closed thread", async () => {
    const { tx, client } = makeTx();
    tx.thread.updateMany.mockResolvedValueOnce({ count: 1 });
    const result = await runBlockCascade(client, ARGS);
    expect(result.closedThreads).toBe(1);
    expect(result.affectedProjects).toEqual([]);
  });
});
