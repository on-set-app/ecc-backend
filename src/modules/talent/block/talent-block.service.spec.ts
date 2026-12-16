import { Prisma } from "@prisma/client";
import type { EventEmitter2 } from "@nestjs/event-emitter";

import { BLOCKED_PRODUCERS_LIST_MAX, BLOCKED_PRODUCERS_MAX } from "@shared";

import { NotFoundError } from "../../../common/errors/app-error";
import { TalentBlockLimitError } from "../../../common/errors/domain-errors";
import type { TalentRepository } from "../talent.repository";

import type { BlockCascadeResult } from "./block-cascade";
import type {
  BlockOutcome,
  TalentBlockRepository,
} from "./talent-block.repository";
import { TalentBlockService } from "./talent-block.service";

const NOTHING: BlockCascadeResult = {
  withdrawnApplications: 0,
  declinedBookings: 0,
  declinedInvitations: 0,
  declinedTapeRequests: 0,
  closedThreads: 0,
  affectedProjects: [],
};

function outcome(
  cascade: Partial<BlockCascadeResult> = {},
  reportId: string | null = null,
): BlockOutcome {
  return {
    producerUserId: "u-producer",
    cascade: { ...NOTHING, ...cascade },
    reportId,
  };
}

function uniqueViolation(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError("dup", {
    code: "P2002",
    clientVersion: "test",
  });
}

/** Prisma 5.22 shapes of a transaction Postgres aborted (prisma-errors.ts). */
function deadlockRaw(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError("Raw query failed", {
    code: "P2010",
    clientVersion: "test",
    meta: { code: "40P01", message: "ERROR: deadlock detected" },
  });
}

function deadlockModel(): Prisma.PrismaClientUnknownRequestError {
  return new Prisma.PrismaClientUnknownRequestError(
    'QueryError(PostgresError { code: "40P01", message: "deadlock detected" })',
    { clientVersion: "test" },
  );
}

function writeConflict(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError("conflict", {
    code: "P2034",
    clientVersion: "test",
  });
}

function setup() {
  const talents = {
    findByUserId: jest
      .fn()
      .mockResolvedValue({ id: "t1", displayName: "Sara Test" }),
  };
  const blocks = {
    block: jest.fn().mockResolvedValue(outcome()),
    unblock: jest.fn().mockResolvedValue(true),
  };
  const events = { emitAsync: jest.fn().mockResolvedValue([]) };
  const svc = new TalentBlockService(
    talents as unknown as TalentRepository,
    blocks as unknown as TalentBlockRepository,
    events as unknown as EventEmitter2,
  );
  return { svc, talents, blocks, events };
}

function emitted(events: { emitAsync: jest.Mock }): string[] {
  return events.emitAsync.mock.calls.map(([name]) => name as string);
}

describe("TalentBlockService.block", () => {
  it("hands the whole body to one transaction, with the cap", async () => {
    const { svc, blocks } = setup();
    await svc.block("u1", {
      producerId: "p1",
      reason: "OTHER",
      note: "late payments",
      alsoReport: true,
    });
    expect(blocks.block).toHaveBeenCalledWith({
      talentId: "t1",
      talentUserId: "u1",
      producerId: "p1",
      reason: "OTHER",
      note: "late payments",
      alsoReport: true,
      max: BLOCKED_PRODUCERS_MAX,
    });
  });

  it("still blocks with the set-2 body (no reason, no note, no report)", async () => {
    const { svc, blocks } = setup();
    await svc.block("u1", { producerId: "p1", alsoReport: false });
    expect(blocks.block).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: undefined,
        note: undefined,
        alsoReport: false,
      }),
    );
  });

  it("answers with the counts and the report id", async () => {
    const { svc, blocks } = setup();
    blocks.block.mockResolvedValue(
      outcome(
        {
          withdrawnApplications: 2,
          declinedBookings: 1,
          declinedInvitations: 3,
          declinedTapeRequests: 1,
          closedThreads: 2,
        },
        "r1",
      ),
    );
    await expect(
      svc.block("u1", { producerId: "p1", alsoReport: true }),
    ).resolves.toEqual({
      withdrawnApplications: 2,
      declinedBookings: 1,
      declinedInvitations: 3,
      closedThreads: 2,
      reportId: "r1",
    });
  });

  it("tells messaging after commit, with the threads the block closed", async () => {
    const { svc, blocks, events } = setup();
    blocks.block.mockResolvedValue(outcome({ closedThreads: 2 }));
    await svc.block("u1", { producerId: "p1", alsoReport: false });
    expect(events.emitAsync).toHaveBeenCalledWith("talent.blocked_producer", {
      talentId: "t1",
      producerId: "p1",
      closedThreads: 2,
    });
  });

  it("sends one neutral notice event listing every affected project", async () => {
    const { svc, blocks, events } = setup();
    blocks.block.mockResolvedValue(
      outcome({
        withdrawnApplications: 2,
        affectedProjects: [
          { projectId: "pr1", projectTitle: "Cairo Nights" },
          { projectId: "pr2", projectTitle: "Nile Ad" },
        ],
      }),
    );
    await svc.block("u1", { producerId: "p1", alsoReport: false });
    expect(events.emitAsync).toHaveBeenCalledWith("talent.unavailable", {
      recipientUserId: "u-producer",
      producerId: "p1",
      talentId: "t1",
      talentDisplayName: "Sara Test",
      projects: [
        { projectId: "pr1", projectTitle: "Cairo Nights" },
        { projectId: "pr2", projectTitle: "Nile Ad" },
      ],
    });
  });

  it("sends no notice when nothing changed (a repeat block)", async () => {
    const { svc, events } = setup();
    await svc.block("u1", { producerId: "p1", alsoReport: false });
    expect(emitted(events)).toEqual(["talent.blocked_producer"]);
  });

  it("never emits a per-item event (withdrawn, declined, tape)", async () => {
    const { svc, blocks, events } = setup();
    blocks.block.mockResolvedValue(
      outcome({
        withdrawnApplications: 1,
        declinedBookings: 1,
        declinedTapeRequests: 1,
        declinedInvitations: 1,
        affectedProjects: [{ projectId: "pr1", projectTitle: "Cairo Nights" }],
      }),
    );
    await svc.block("u1", { producerId: "p1", alsoReport: false });
    expect(emitted(events)).toEqual([
      "talent.blocked_producer",
      "talent.unavailable",
    ]);
  });

  it("emits nothing when the transaction fails (404, 409, any error)", async () => {
    for (const err of [
      new NotFoundError("Producer not found"),
      new TalentBlockLimitError("full"),
      new Error("write failed"),
    ]) {
      const { svc, blocks, events } = setup();
      blocks.block.mockRejectedValue(err);
      await expect(
        svc.block("u1", { producerId: "p1", alsoReport: true }),
      ).rejects.toBe(err);
      expect(events.emitAsync).not.toHaveBeenCalled();
    }
  });

  it("retries once when its report raced the talent's own report", async () => {
    const { svc, blocks } = setup();
    blocks.block
      .mockRejectedValueOnce(uniqueViolation())
      .mockResolvedValueOnce(outcome({}, "r-existing"));
    await expect(
      svc.block("u1", { producerId: "p1", alsoReport: true }),
    ).resolves.toMatchObject({ reportId: "r-existing" });
    expect(blocks.block).toHaveBeenCalledTimes(2);
  });

  it("does not retry without a report, nor a second time", async () => {
    const noReport = setup();
    noReport.blocks.block.mockRejectedValue(uniqueViolation());
    await expect(
      noReport.svc.block("u1", { producerId: "p1", alsoReport: false }),
    ).rejects.toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect(noReport.blocks.block).toHaveBeenCalledTimes(1);

    const twice = setup();
    twice.blocks.block.mockRejectedValue(uniqueViolation());
    await expect(
      twice.svc.block("u1", { producerId: "p1", alsoReport: true }),
    ).rejects.toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect(twice.blocks.block).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["a raw-query deadlock", deadlockRaw()],
    ["a model-query deadlock", deadlockModel()],
    ["Prisma's write conflict", writeConflict()],
  ])(
    "retries once after %s, with or without a report",
    async (_label, error) => {
      for (const alsoReport of [false, true]) {
        const { svc, blocks, events } = setup();
        blocks.block
          .mockRejectedValueOnce(error)
          .mockResolvedValueOnce(outcome({ declinedBookings: 1 }));
        await expect(
          svc.block("u1", { producerId: "p1", alsoReport }),
        ).resolves.toMatchObject({ declinedBookings: 1 });
        expect(blocks.block).toHaveBeenCalledTimes(2);
        // Events only for the run that committed.
        expect(emitted(events)).toEqual(["talent.blocked_producer"]);
      }
    },
  );

  it("gives up after a second deadlock", async () => {
    const { svc, blocks, events } = setup();
    blocks.block.mockRejectedValue(deadlockRaw());
    await expect(
      svc.block("u1", { producerId: "p1", alsoReport: false }),
    ).rejects.toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect(blocks.block).toHaveBeenCalledTimes(2);
    expect(events.emitAsync).not.toHaveBeenCalled();
  });

  // Cloud Run: CPU exists only while the request is open, so the thread
  // close and the notices must finish before the response, not after it.
  it("waits for the block listeners before answering", async () => {
    const { svc, events } = setup();
    let listenersDone = false;
    events.emitAsync.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 5));
      listenersDone = true;
    });
    await svc.block("u1", { producerId: "p1", alsoReport: false });
    expect(listenersDone).toBe(true);
  });

  it("throws NotFound without a talent profile", async () => {
    const { svc, talents, blocks } = setup();
    talents.findByUserId.mockResolvedValue(null);
    await expect(
      svc.block("u1", { producerId: "p1", alsoReport: false }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(blocks.block).not.toHaveBeenCalled();
  });

  it("the list cap is at least the blocking cap", () => {
    expect(BLOCKED_PRODUCERS_LIST_MAX).toBeGreaterThanOrEqual(
      BLOCKED_PRODUCERS_MAX,
    );
  });
});

describe("TalentBlockService.unblock", () => {
  it("drops the block and tells messaging to reopen", async () => {
    const { svc, blocks, events } = setup();
    await svc.unblock("u1", "p1");
    expect(blocks.unblock).toHaveBeenCalledWith("t1", "p1");
    expect(events.emitAsync).toHaveBeenCalledWith("talent.unblocked_producer", {
      talentId: "t1",
      producerId: "p1",
    });
  });

  it("is idempotent when the producer was not blocked", async () => {
    const { svc, blocks, events } = setup();
    blocks.unblock.mockResolvedValue(false);
    await svc.unblock("u1", "p2");
    expect(events.emitAsync).not.toHaveBeenCalled();
  });

  it("still answers when an unblock listener fails", async () => {
    const { svc, events } = setup();
    events.emitAsync.mockRejectedValue(new Error("reopen failed"));
    await expect(svc.unblock("u1", "p1")).resolves.toBeUndefined();
  });

  it("throws NotFound without a talent profile", async () => {
    const { svc, talents } = setup();
    talents.findByUserId.mockResolvedValue(null);
    await expect(svc.unblock("u1", "p1")).rejects.toBeInstanceOf(NotFoundError);
  });
});
