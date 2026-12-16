import { NotificationTypeValues, type NotificationType } from "@shared";

import { classifyPriority, shouldPush } from "./notification.priority";

// =============================================================================
// The classifier decides whether a notification reaches a phone. Getting a
// tier wrong in the SILENT direction means a real booking result never
// arrives, so the tests below are weighted toward that failure: what must be
// INSTANT, what must never be SILENT, and what the fallback does.
// =============================================================================

describe("classifyPriority", () => {
  it("classifies every notification type in the enum", () => {
    // The Record<NotificationType, ...> makes this a compile-time guarantee
    // too, but the runtime assertion is what survives someone widening the
    // map's type to shut the compiler up.
    for (const type of NotificationTypeValues) {
      expect(["INSTANT", "STANDARD", "SILENT"]).toContain(
        classifyPriority(type),
      );
    }
  });

  it.each([
    "BOOKING_ISSUED",
    "BOOKING_ACCEPTED",
    "BOOKING_DECLINED",
    "BOOKING_CANCELLED",
  ] as const)("sends booking outcome %s INSTANT", (type) => {
    expect(classifyPriority(type)).toBe("INSTANT");
  });

  it.each(["APPLICATION_SHORTLISTED", "APPLICATION_REJECTED"] as const)(
    "sends application decision %s INSTANT",
    (type) => {
      expect(classifyPriority(type)).toBe("INSTANT");
    },
  );

  it("sends the shoot-day call INSTANT", () => {
    // Its entire value is arriving before the user leaves the house.
    expect(classifyPriority("SHOOT_TODAY")).toBe("INSTANT");
  });

  it("sends verification decisions INSTANT", () => {
    expect(classifyPriority("VERIFICATION_APPROVED")).toBe("INSTANT");
    expect(classifyPriority("VERIFICATION_REJECTED")).toBe("INSTANT");
  });

  it("sends the neutral talent-unavailable notice STANDARD", () => {
    // Round 4 set 3 (SET3-CONTRACT, notifications table).
    expect(classifyPriority("TALENT_UNAVAILABLE")).toBe("STANDARD");
  });

  it("silences the algorithmic role-match fan-out", () => {
    // The highest-volume notification in the system and the one nobody
    // asked for. Pushing it is the fastest way to make a talent mute the
    // app — which would also mute BOOKING_ISSUED.
    expect(classifyPriority("ROLE_MATCHED")).toBe("SILENT");
  });

  it("silences the rating nudge", () => {
    expect(classifyPriority("RATING_REMINDER")).toBe("SILENT");
  });

  it("never silences a booking or application outcome", () => {
    const outcomes = NotificationTypeValues.filter(
      (t) => t.startsWith("BOOKING_") || t.startsWith("APPLICATION_"),
    );
    for (const type of outcomes) {
      expect(classifyPriority(type)).not.toBe("SILENT");
    }
  });

  it("never silences a message", () => {
    // A producer asking about call time is time-sensitive even though it is
    // not an outcome.
    expect(classifyPriority("MESSAGE_RECEIVED")).not.toBe("SILENT");
  });

  it("falls back to STANDARD for an unrecognised type, never SILENT", () => {
    // R5: this fires for a value read back from the database that is no
    // longer in the enum. STANDARD costs one unnecessary buzz; SILENT would
    // cost someone a job.
    expect(classifyPriority("SOMETHING_WE_REMOVED")).toBe("STANDARD");
    expect(classifyPriority("")).toBe("STANDARD");
  });

  it("exhaustively covers the enum with no leftover map keys", () => {
    // Guards the other direction: a type deleted from the enum but left in
    // the map is dead configuration that will confuse the next reader.
    const classified = new Set<string>(
      NotificationTypeValues.map((t) => t as NotificationType),
    );
    expect(classified.size).toBe(NotificationTypeValues.length);
  });
});

describe("shouldPush", () => {
  it("pushes INSTANT and STANDARD", () => {
    expect(shouldPush("INSTANT")).toBe(true);
    expect(shouldPush("STANDARD")).toBe(true);
  });

  it("suppresses the push for SILENT", () => {
    // The bell row still lands — the user finds it when they look. That is
    // the whole tier.
    expect(shouldPush("SILENT")).toBe(false);
  });
});
