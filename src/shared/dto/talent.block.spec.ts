import {
  BlockPreviewQuery,
  BlockPreviewResult,
  BlockProducerInput,
  BlockProducerResult,
} from "./talent";

// Round 4 set 3 (SET3-CONTRACT §4.1): the block body grows, additively.
describe("BlockProducerInput", () => {
  it("still accepts the set-2 body { producerId }", () => {
    expect(BlockProducerInput.parse({ producerId: "p1" })).toEqual({
      producerId: "p1",
      alsoReport: false,
    });
  });

  it("strips unknown keys instead of refusing them (not strict)", () => {
    expect(
      BlockProducerInput.parse({ producerId: "p1", somethingNew: true }),
    ).toEqual({ producerId: "p1", alsoReport: false });
  });

  it("takes a reason, a trimmed note and alsoReport", () => {
    expect(
      BlockProducerInput.parse({
        producerId: "p1",
        reason: "HARASSMENT",
        note: "  kept messaging at night  ",
        alsoReport: true,
      }),
    ).toEqual({
      producerId: "p1",
      reason: "HARASSMENT",
      note: "kept messaging at night",
      alsoReport: true,
    });
  });

  it("refuses OTHER without a note, on path ['note']", () => {
    for (const note of [undefined, "", "   "]) {
      const parsed = BlockProducerInput.safeParse({
        producerId: "p1",
        reason: "OTHER",
        ...(note === undefined ? {} : { note }),
      });
      expect(parsed.success).toBe(false);
      if (!parsed.success)
        expect(parsed.error.issues[0].path).toEqual(["note"]);
    }
  });

  it("accepts OTHER with a note", () => {
    expect(
      BlockProducerInput.safeParse({
        producerId: "p1",
        reason: "OTHER",
        note: "x",
      }).success,
    ).toBe(true);
  });

  it("refuses a note over 500 characters and an unknown reason", () => {
    expect(
      BlockProducerInput.safeParse({ producerId: "p1", note: "a".repeat(501) })
        .success,
    ).toBe(false);
    expect(
      BlockProducerInput.safeParse({ producerId: "p1", reason: "SPAM" })
        .success,
    ).toBe(false);
  });

  it("refuses a blank producerId", () => {
    expect(BlockProducerInput.safeParse({ producerId: " " }).success).toBe(
      false,
    );
  });
});

describe("BlockProducerResult", () => {
  it("has the five counts and a nullable report id", () => {
    expect(
      BlockProducerResult.parse({
        withdrawnApplications: 1,
        declinedBookings: 0,
        cancelledBookings: 1,
        declinedInvitations: 2,
        closedThreads: 1,
        reportId: null,
      }),
    ).toMatchObject({ cancelledBookings: 1, reportId: null });
  });

  // Round 4 simplification 02: a count, not a list of bookings.
  it("takes cancelledBookings as a non-negative whole number only", () => {
    const base = {
      withdrawnApplications: 0,
      declinedBookings: 0,
      declinedInvitations: 0,
      closedThreads: 0,
      reportId: null,
    };
    for (const bad of [[], [{ bookingId: "b1" }], -1, 1.5, "1", undefined]) {
      expect(
        BlockProducerResult.safeParse({ ...base, cancelledBookings: bad })
          .success,
      ).toBe(false);
    }
  });
});

describe("BlockPreviewResult", () => {
  it("lists the bookings a block would cancel, dates nullable", () => {
    expect(
      BlockPreviewResult.parse({
        producerId: "p1",
        cancelsBookings: [
          {
            bookingId: "b1",
            projectTitle: "Nile Ad",
            roleTitle: "Lead",
            shootStart: "2027-01-10T00:00:00.000Z",
            shootEnd: null,
          },
        ],
      }).cancelsBookings,
    ).toHaveLength(1);
    expect(
      BlockPreviewResult.parse({ producerId: "p1", cancelsBookings: [] })
        .cancelsBookings,
    ).toEqual([]);
  });

  it("requires a producerId on the query", () => {
    expect(BlockPreviewQuery.safeParse({}).success).toBe(false);
    expect(BlockPreviewQuery.safeParse({ producerId: " " }).success).toBe(
      false,
    );
    expect(BlockPreviewQuery.parse({ producerId: "p1" })).toEqual({
      producerId: "p1",
    });
  });
});
