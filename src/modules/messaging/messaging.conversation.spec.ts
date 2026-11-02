import { deriveConversation } from "./messaging.conversation";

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
