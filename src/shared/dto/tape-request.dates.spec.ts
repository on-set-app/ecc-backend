import { CreateTapeRequestInput, SubmitTapeInput } from "./tape-request";

// Q1.5 (QA F-15): a self-tape request cannot be overdue on arrival.
describe("CreateTapeRequestInput.dueAt", () => {
  const base = { instructions: "Read scene 4, medium shot." };

  it("accepts a future due date", () => {
    const dueAt = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();
    expect(CreateTapeRequestInput.safeParse({ ...base, dueAt }).success).toBe(
      true,
    );
  });

  it("rejects a due date in the past", () => {
    const dueAt = new Date(Date.now() - 60 * 1000).toISOString();
    const r = CreateTapeRequestInput.safeParse({ ...base, dueAt });
    expect(r.success).toBe(false);
  });

  it("stays optional", () => {
    expect(CreateTapeRequestInput.safeParse(base).success).toBe(true);
  });
});

// QA 2026-11-02: omitting durationMs skipped the producer's length limit.
describe("SubmitTapeInput.durationMs", () => {
  it("is required", () => {
    expect(
      SubmitTapeInput.safeParse({ tapeKey: "talent/t1/tape/a.mp4" }).success,
    ).toBe(false);
    expect(
      SubmitTapeInput.safeParse({
        tapeKey: "talent/t1/tape/a.mp4",
        durationMs: 12_000,
      }).success,
    ).toBe(true);
  });
});
