import {
  deriveConversation,
  deriveConversationAfterUnblock,
} from "./messaging.conversation";

// =============================================================================
// deriveConversation — the thread's status as a pure function of the
// application and its latest booking (QA 2026-11-02, "thread status lags the
// booking state"). Order of events no longer matters: whichever listener runs
// last reads the committed state and writes the same answer.
// =============================================================================

const at = new Date("2026-11-01T10:00:00Z");

describe("deriveConversation", () => {
  it("archives and closes a thread whose application was rejected or withdrawn", () => {
    for (const status of ["REJECTED", "WITHDRAWN"] as const) {
      expect(deriveConversation(status, null)).toEqual({
        status: "ARCHIVED",
        open: false,
      });
    }
  });

  it("leaves a thread with no booking alone", () => {
    expect(deriveConversation("SHORTLISTED", null)).toBeNull();
  });

  it("confirms and opens on an ACCEPTED latest booking", () => {
    expect(
      deriveConversation("BOOKED", { status: "ACCEPTED", acceptedAt: at }),
    ).toEqual({ status: "CONFIRMED", open: true });
  });

  it("archives on COMPLETED and on cancel-after-accept", () => {
    expect(
      deriveConversation("BOOKED", { status: "COMPLETED", acceptedAt: at }),
    ).toEqual({ status: "ARCHIVED", open: false });
    expect(
      deriveConversation("SHORTLISTED", {
        status: "CANCELLED",
        acceptedAt: at,
      }),
    ).toEqual({ status: "ARCHIVED", open: false });
  });

  it("keeps the thread PENDING and open for a fresh offer, a decline or a cancel-from-ISSUED", () => {
    for (const status of ["ISSUED", "DECLINED", "CANCELLED"] as const) {
      expect(
        deriveConversation("SHORTLISTED", { status, acceptedAt: null }),
      ).toEqual({ status: "PENDING", open: true });
    }
  });
});

// QA 2026-11-02 (N-3): a block closes a shortlisted thread before any
// booking exists, a state deriveConversation leaves "unchanged". The
// unblock derivation answers it: a still-shortlisted application is open.
describe("deriveConversationAfterUnblock", () => {
  it("reopens a shortlisted application's thread with no booking yet", () => {
    expect(deriveConversationAfterUnblock("SHORTLISTED", null)).toEqual({
      status: "PENDING",
      open: true,
    });
  });

  it("follows the booking state when there is one", () => {
    expect(
      deriveConversationAfterUnblock("BOOKED", {
        status: "ACCEPTED",
        acceptedAt: at,
      }),
    ).toEqual({ status: "CONFIRMED", open: true });
    expect(
      deriveConversationAfterUnblock("BOOKED", {
        status: "COMPLETED",
        acceptedAt: at,
      }),
    ).toEqual({ status: "ARCHIVED", open: false });
  });

  it("keeps a rejected or withdrawn application closed", () => {
    for (const status of ["REJECTED", "WITHDRAWN"] as const) {
      expect(deriveConversationAfterUnblock(status, null)).toEqual({
        status: "ARCHIVED",
        open: false,
      });
    }
  });

  it("leaves a SUBMITTED application's thread as it is", () => {
    expect(deriveConversationAfterUnblock("SUBMITTED", null)).toBeNull();
  });
});
