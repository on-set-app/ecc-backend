import type { Prisma } from "@prisma/client";

import type { BlockCascadeResult } from "./block-cascade";
import {
  NEW_BLOCK_ROW_COUNTS,
  blockOutcomeCounts,
  recordBlockOutcome,
  storedCascade,
} from "./block-outcome";

// Unit view of what a block keeps on its row. The real UPDATE (adding to the
// totals, NULL staying NULL, the report link kept) runs end to end in
// test/integration/talent-block-admin-row.spec.

const COUNTS = {
  withdrawnApplications: 2,
  declinedBookings: 1,
  declinedInvitations: 3,
  closedThreads: 4,
  cancelledBookings: 5,
};

function makeTx() {
  const executeRaw = jest.fn().mockResolvedValue(1);
  const client = {
    $executeRaw: executeRaw,
  } as unknown as Prisma.TransactionClient;
  const statement = () => executeRaw.mock.calls[0][0] as Prisma.Sql;
  return { executeRaw, client, statement };
}

/** The statement's text on one line, for reading the SET list. */
function flat(sql: Prisma.Sql): string {
  return sql.text.replace(/\s+/g, " ").trim();
}

describe("recordBlockOutcome", () => {
  it("adds each count to the row's total and binds every value", async () => {
    const { client, statement } = makeTx();
    await recordBlockOutcome(client, {
      talentId: "t1",
      producerId: "p1",
      cascade: COUNTS,
      reportId: "r1",
    });
    const sql = flat(statement());
    for (const column of Object.keys(COUNTS)) {
      expect(sql).toContain(`"${column}" = "${column}" + $`);
    }
    expect(sql).toContain(
      `"reportId" = COALESCE(CAST($6 AS TEXT), "reportId")`,
    );
    expect(sql).toContain(`WHERE "talentId" = $7 AND "producerId" = $8`);
    expect(statement().values).toEqual([2, 1, 3, 4, 5, "r1", "t1", "p1"]);
  });

  it("binds a null report id, which keeps the stored one", async () => {
    const { client, statement } = makeTx();
    await recordBlockOutcome(client, {
      talentId: "t1",
      producerId: "p1",
      cascade: NEW_BLOCK_ROW_COUNTS,
      reportId: null,
    });
    expect(statement().values).toEqual([0, 0, 0, 0, 0, null, "t1", "p1"]);
  });

  it("does not touch updatedAt", async () => {
    const { client, statement } = makeTx();
    await recordBlockOutcome(client, {
      talentId: "t1",
      producerId: "p1",
      cascade: COUNTS,
      reportId: null,
    });
    expect(statement().text).not.toContain("updatedAt");
  });

  it("writes only the five wire counts, not the tape requests", async () => {
    const { client, statement } = makeTx();
    await recordBlockOutcome(client, {
      talentId: "t1",
      producerId: "p1",
      cascade: { ...COUNTS, declinedTapeRequests: 9 } as typeof COUNTS,
      reportId: null,
    });
    expect(statement().text).not.toContain("Tape");
    expect(statement().values).not.toContain(9);
  });
});

describe("blockOutcomeCounts", () => {
  it("stores the cancelled bookings as a count", () => {
    const cancelled = { applicationId: "a", roleTitle: "R", projectId: "p" };
    const cascade = {
      withdrawnApplications: 2,
      declinedBookings: 1,
      declinedInvitations: 3,
      closedThreads: 4,
      declinedTapeRequests: 9,
      cancelledBookings: [
        { ...cancelled, bookingId: "b1", projectTitle: "One" },
        { ...cancelled, bookingId: "b2", projectTitle: "Two" },
      ],
      affectedProjects: [],
    } as unknown as BlockCascadeResult;
    expect(blockOutcomeCounts(cascade)).toEqual({
      withdrawnApplications: 2,
      declinedBookings: 1,
      declinedInvitations: 3,
      closedThreads: 4,
      cancelledBookings: 2,
    });
  });
});

describe("storedCascade", () => {
  it("gives the five counts when the row has them", () => {
    expect(storedCascade(COUNTS)).toEqual(COUNTS);
  });

  it("gives zeros as zeros, not null", () => {
    expect(storedCascade(NEW_BLOCK_ROW_COUNTS)).toEqual(NEW_BLOCK_ROW_COUNTS);
  });

  it("gives null for a row from before the counts were kept", () => {
    expect(
      storedCascade({
        withdrawnApplications: null,
        declinedBookings: null,
        declinedInvitations: null,
        closedThreads: null,
        cancelledBookings: null,
      }),
    ).toBeNull();
  });

  it("gives null rather than a partial set", () => {
    expect(storedCascade({ ...COUNTS, closedThreads: null })).toBeNull();
    expect(storedCascade({ ...COUNTS, cancelledBookings: null })).toBeNull();
  });
});
