import { CreateTapeRequestInput } from "./tape-request";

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
