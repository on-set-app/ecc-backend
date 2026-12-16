import { BlockProducerInput, BlockProducerResult } from "./talent";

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
  it("has the four counts and a nullable report id", () => {
    expect(
      BlockProducerResult.parse({
        withdrawnApplications: 1,
        declinedBookings: 0,
        declinedInvitations: 2,
        closedThreads: 1,
        reportId: null,
      }),
    ).toMatchObject({ reportId: null });
  });
});
