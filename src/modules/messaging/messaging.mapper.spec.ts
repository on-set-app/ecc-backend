import { messageBodyFor } from "./messaging.mapper";
import { SYSTEM_PARAMS_NEUTRAL } from "./messaging.system-templates";

// =============================================================================
// messageBodyFor — the SYSTEM line as the viewer reads it (QA 2026-11-02).
// N-9: rows written before systemParams existed (158 of 204 on dev) used to
// fall back to the stored body, which was rendered for the RECIPIENT — so the
// other side read "You cancelled the booking" for a cancel they never made.
// Without tokens the line is now neutral and side-agnostic.
// =============================================================================

const TALENT_EN = { side: "TALENT", locale: "en" } as const;
const PRODUCER_AR = { side: "PRODUCER", locale: "ar" } as const;

function system(
  systemEventType: string,
  systemParams: unknown,
  body = "You cancelled the booking.",
) {
  return {
    kind: "SYSTEM" as const,
    body,
    systemEventType,
    systemParams: systemParams as never,
  };
}

describe("messageBodyFor", () => {
  it("renders a tokenised line for the viewer's side and locale", () => {
    const msg = system("booking.cancelled", { producer: "Mizan" });
    expect(messageBodyFor(msg, TALENT_EN)).toBe("Mizan cancelled the booking.");
    expect(messageBodyFor(msg, PRODUCER_AR)).toBe("ألغيت الحجز.");
  });

  it.each([
    ["null params", null],
    ["the neutral marker", SYSTEM_PARAMS_NEUTRAL],
  ])("renders a neutral line, never the stored body, for %s", (_l, params) => {
    const msg = system("booking.cancelled", params);
    expect(messageBodyFor(msg, TALENT_EN)).toBe("Booking cancelled.");
    expect(messageBodyFor(msg, PRODUCER_AR)).toBe("تم إلغاء الحجز.");
  });

  it("has a neutral line for every narrated event", () => {
    for (const event of [
      "application.shortlisted",
      "booking.issued",
      "booking.accepted",
      "booking.declined",
      "booking.cancelled",
      "booking.completed",
      "tape_request.created",
      "tape_request.submitted",
      "tape_request.declined",
      "tape_request.cancelled",
      "contact.revealed",
    ]) {
      const msg = system(event, null, "STORED");
      for (const viewer of [TALENT_EN, PRODUCER_AR]) {
        const body = messageBodyFor(msg, viewer);
        expect(body).not.toBe("STORED");
        expect(body).not.toMatch(/\{|\bYou\b|^ /);
      }
    }
  });

  it("keeps USER bodies verbatim", () => {
    const msg = {
      kind: "USER" as const,
      body: "hello",
      systemEventType: null,
      systemParams: null,
    };
    expect(messageBodyFor(msg, TALENT_EN)).toBe("hello");
  });
});
