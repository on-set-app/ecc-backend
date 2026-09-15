import {
  CreateProjectInput,
  UpdateProjectInput,
  isNotInThePast,
} from "./project";

// =============================================================================
// Q1.5 (QA P-18) — scheduling fields refuse the past, with one day of slack.
// =============================================================================

const DAY_MS = 24 * 60 * 60 * 1000;
const iso = (offsetMs: number): string =>
  new Date(Date.now() + offsetMs).toISOString();

const BASE = {
  title: "Feature film",
  type: "FILM",
  description: "A long enough description for the schema to accept it.",
  city: "Cairo",
  governorate: "Cairo",
} as const;

describe("isNotInThePast", () => {
  it("accepts now, the future, and up to one day back", () => {
    const now = Date.now();
    expect(isNotInThePast(new Date(now).toISOString(), now)).toBe(true);
    expect(isNotInThePast(new Date(now + DAY_MS).toISOString(), now)).toBe(
      true,
    );
    expect(
      isNotInThePast(new Date(now - DAY_MS + 1000).toISOString(), now),
    ).toBe(true);
  });

  it("rejects anything older than a day", () => {
    const now = Date.now();
    expect(isNotInThePast(new Date(now - 2 * DAY_MS).toISOString(), now)).toBe(
      false,
    );
  });
});

describe("CreateProjectInput — dates", () => {
  it("accepts a future shoot window and deadline", () => {
    const r = CreateProjectInput.safeParse({
      ...BASE,
      shootStart: iso(10 * DAY_MS),
      shootEnd: iso(12 * DAY_MS),
      applyDeadline: iso(5 * DAY_MS),
    });
    expect(r.success).toBe(true);
  });

  it("names every past field", () => {
    const r = CreateProjectInput.safeParse({
      ...BASE,
      shootStart: iso(-5 * DAY_MS),
      shootEnd: iso(-3 * DAY_MS),
      applyDeadline: iso(-6 * DAY_MS),
    });
    expect(r.success).toBe(false);
    const paths = r.success ? [] : r.error.issues.map((i) => i.path[0]);
    expect(paths).toEqual(
      expect.arrayContaining(["shootStart", "shootEnd", "applyDeadline"]),
    );
  });
});

describe("UpdateProjectInput — dates", () => {
  it("rejects moving a shoot into the past", () => {
    const r = UpdateProjectInput.safeParse({ shootStart: iso(-3 * DAY_MS) });
    expect(r.success).toBe(false);
  });

  it("still allows clearing a date with null", () => {
    expect(
      UpdateProjectInput.safeParse({ shootStart: null, applyDeadline: null })
        .success,
    ).toBe(true);
  });
});
