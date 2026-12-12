import {
  accountExists,
  finishedAccountRole,
  type FinishedAccountCandidate,
} from "./finished-account";

// =============================================================================
// Round 4 (A1): which user rows count as a FINISHED account. Only those get
// 409 ACCOUNT_EXISTS on a signup; every other row signs up as before.
// =============================================================================

const LIVE = { deletedAt: null };
const GONE = { deletedAt: new Date("2026-09-15T10:00:00Z") };
const CONFIRMED = new Date("2026-11-01T00:00:00Z");

// roleConfirmedAt rides along to show it does not decide anything.
type Row = FinishedAccountCandidate & { readonly roleConfirmedAt: Date | null };

function row(overrides: Partial<Row>): Row {
  return {
    role: "TALENT" as const,
    roleConfirmedAt: CONFIRMED,
    deletedAt: null,
    talentProfile: null,
    producerProfile: null,
    ...overrides,
  };
}

describe("finishedAccountRole", () => {
  it("is TALENT for a talent with a live talent profile", () => {
    expect(finishedAccountRole(row({ talentProfile: LIVE }))).toBe("TALENT");
  });

  it("is PRODUCER for a producer with a live producer profile", () => {
    expect(
      finishedAccountRole(row({ role: "PRODUCER", producerProfile: LIVE })),
    ).toBe("PRODUCER");
  });

  it("counts a profile even when the role was never confirmed (pre-confirm rows, dev seeds)", () => {
    expect(
      finishedAccountRole(
        row({ role: "PRODUCER", roleConfirmedAt: null, producerProfile: LIVE }),
      ),
    ).toBe("PRODUCER");
  });

  it.each([
    ["a fresh row: no role picked, no profile", row({ roleConfirmedAt: null })],
    ["a confirmed talent with no profile yet", row({})],
    ["a confirmed producer with no profile yet", row({ role: "PRODUCER" })],
    [
      "a producer whose only profile is a talent one",
      row({ role: "PRODUCER", talentProfile: LIVE }),
    ],
    ["a soft-deleted profile", row({ talentProfile: GONE })],
    [
      "a deleted (locked) account — it keeps ACCOUNT_LOCKED",
      row({ deletedAt: GONE.deletedAt, talentProfile: LIVE }),
    ],
    [
      "an admin — it keeps ADMIN_AUTH_REQUIRED",
      row({ role: "ADMIN", talentProfile: LIVE, producerProfile: LIVE }),
    ],
    [
      "a row read without its profiles",
      row({ talentProfile: undefined, producerProfile: undefined }),
    ],
  ])("is null for %s", (_label, user) => {
    expect(finishedAccountRole(user)).toBeNull();
  });
});

// =============================================================================
// Round 4 set 2: what POST /auth/email/status calls `exists`, which also picks
// the code email's copy and whether verify without a signup block answers
// SIGNUP_REQUIRED. A finished account or a live admin; nothing else.
// =============================================================================
describe("accountExists", () => {
  it.each([
    ["a finished talent", row({ talentProfile: LIVE })],
    ["a finished producer", row({ role: "PRODUCER", producerProfile: LIVE })],
    [
      "a finished producer that never confirmed its role (dev seeds)",
      row({ role: "PRODUCER", roleConfirmedAt: null, producerProfile: LIVE }),
    ],
    [
      "an admin (sign-in then answers ADMIN_AUTH_REQUIRED)",
      row({ role: "ADMIN" }),
    ],
  ])("is true for %s", (_label, user) => {
    expect(accountExists(user)).toBe(true);
  });

  it.each([
    ["no row", null],
    ["a fresh row: no role picked, no profile", row({ roleConfirmedAt: null })],
    ["a confirmed talent with no profile yet", row({})],
    ["a confirmed producer with no profile yet", row({ role: "PRODUCER" })],
    ["a soft-deleted profile", row({ talentProfile: GONE })],
    [
      "a deleted (locked) finished account",
      row({ deletedAt: GONE.deletedAt, talentProfile: LIVE }),
    ],
    ["a deleted admin", row({ role: "ADMIN", deletedAt: GONE.deletedAt })],
  ])("is false for %s", (_label, user) => {
    expect(accountExists(user)).toBe(false);
  });
});
