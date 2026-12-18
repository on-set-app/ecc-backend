import { AdminTalentBlockRow } from "./admin-talent-block";

// Set 3 follow-up: the admin block row carries what the block did and the
// report it filed or matched, additively; both null on an older block.
const BASE = {
  talent: { id: "t1", userId: "u-t", displayName: "Sara Test" },
  producer: { id: "p1", userId: "u-p", companyName: "Mizan Studios" },
  reason: "HARASSMENT",
  note: null,
  createdAt: "2026-12-16T10:00:00.000Z",
  updatedAt: "2026-12-16T10:00:00.000Z",
};

const COUNTS = {
  withdrawnApplications: 2,
  declinedBookings: 1,
  declinedInvitations: 1,
  closedThreads: 2,
  // Round 4 simplification 02.
  cancelledBookings: 1,
};

describe("AdminTalentBlockRow — cascade and reportId", () => {
  it("takes the five counts and a report id", () => {
    const row = AdminTalentBlockRow.parse({
      ...BASE,
      cascade: COUNTS,
      reportId: "r1",
    });
    expect(row.cascade).toEqual(COUNTS);
    expect(row.reportId).toBe("r1");
  });

  it("takes null for both (a block from before the change)", () => {
    const row = AdminTalentBlockRow.parse({
      ...BASE,
      cascade: null,
      reportId: null,
    });
    expect(row).toMatchObject({ cascade: null, reportId: null });
  });

  it("refuses a negative or partial count set", () => {
    expect(
      AdminTalentBlockRow.safeParse({
        ...BASE,
        cascade: { ...COUNTS, closedThreads: -1 },
        reportId: null,
      }).success,
    ).toBe(false);
    const { closedThreads: _omitted, ...partial } = COUNTS;
    expect(
      AdminTalentBlockRow.safeParse({
        ...BASE,
        cascade: partial,
        reportId: null,
      }).success,
    ).toBe(false);
    const { cancelledBookings: _missing, ...withoutCancelled } = COUNTS;
    expect(
      AdminTalentBlockRow.safeParse({
        ...BASE,
        cascade: withoutCancelled,
        reportId: null,
      }).success,
    ).toBe(false);
  });

  it("does not put the tape request count on the wire", () => {
    const row = AdminTalentBlockRow.parse({
      ...BASE,
      cascade: { ...COUNTS, declinedTapeRequests: 1 },
      reportId: null,
    });
    expect(row.cascade).toEqual(COUNTS);
  });
});
