import {
  MESSAGE_EDIT_WINDOW_MINUTES,
  MESSAGE_QUOTE_EXCERPT_MAX,
} from "@shared";

import {
  editableSentAfter,
  editableUntilFor,
  editWindowEnd,
  messageBodyFor,
  pinnedAtFor,
  quoteExcerpt,
  toMessageQuote,
  toMessageView,
  type MessageWithFromUser,
} from "./messaging.mapper";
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
    expect(messageBodyFor(msg, PRODUCER_AR)).toBe("الحجز اتلغى.");
  });

  it("has a neutral line for every narrated event", () => {
    for (const event of [
      "application.shortlisted",
      "booking.issued",
      "booking.accepted",
      "booking.declined",
      "booking.cancelled",
      "booking.completed",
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

// =============================================================================
// UX phase B2 — the caller's own pin, and the reply quote.
// =============================================================================

describe("pinnedAtFor", () => {
  const talentPin = new Date("2026-12-21T09:00:00.000Z");
  const thread = { talentPinnedAt: talentPin, producerPinnedAt: null };

  it("reads only the viewer's own side", () => {
    expect(pinnedAtFor(thread, "TALENT")).toBe(talentPin);
    // The talent's pin never shows to the producer.
    expect(pinnedAtFor(thread, "PRODUCER")).toBeNull();
  });
});

describe("toMessageQuote", () => {
  const target = {
    id: "m-target",
    kind: "USER" as const,
    body: "  Are you free\n\non the 12th?  ",
    fromId: "u-prod",
    systemEventType: null,
    systemParams: null,
    from: { role: "PRODUCER" as const },
  };

  it("carries id, kind, sender id and side, and a one-line excerpt", () => {
    expect(toMessageQuote(target, TALENT_EN)).toEqual({
      id: "m-target",
      kind: "USER",
      fromId: "u-prod",
      fromSide: "PRODUCER",
      excerpt: "Are you free on the 12th?",
      deleted: false,
    });
  });

  // Update 5
  it("quotes a deleted target as the deleted line in the reader's language, never its text", () => {
    const deletedTarget = { ...target, body: "", deletedAt: new Date() };
    expect(toMessageQuote(deletedTarget, TALENT_EN)).toMatchObject({
      excerpt: "This message was deleted",
      deleted: true,
    });
    expect(toMessageQuote(deletedTarget, PRODUCER_AR)).toMatchObject({
      excerpt: "تم حذف هذه الرسالة",
      deleted: true,
    });
  });

  it("has no sender side when the sender's row is gone", () => {
    const quote = toMessageQuote(
      { ...target, fromId: null, from: null },
      TALENT_EN,
    );
    expect(quote).toMatchObject({ fromId: null, fromSide: null });
  });

  it("renders a SYSTEM target for the reader, never its stored body", () => {
    const quote = toMessageQuote(
      {
        ...target,
        kind: "SYSTEM",
        body: "You cancelled the booking.",
        fromId: null,
        from: null,
        systemEventType: "booking.cancelled",
        systemParams: { producer: "Mizan" } as never,
      },
      TALENT_EN,
    );
    expect(quote.excerpt).toBe("Mizan cancelled the booking.");
  });
});

describe("quoteExcerpt", () => {
  it("keeps a short text as it is, collapsing whitespace", () => {
    expect(quoteExcerpt("مرحبا\t بك")).toBe("مرحبا بك");
  });

  it("keeps a text of exactly the maximum", () => {
    const text = "a".repeat(MESSAGE_QUOTE_EXCERPT_MAX);
    expect(quoteExcerpt(text)).toBe(text);
  });

  it("cuts a longer text to the maximum, ending in an ellipsis", () => {
    const out = quoteExcerpt("b".repeat(MESSAGE_QUOTE_EXCERPT_MAX + 50));
    expect(Array.from(out)).toHaveLength(MESSAGE_QUOTE_EXCERPT_MAX);
    expect(out.endsWith("…")).toBe(true);
  });

  it("counts code points, so a cut never splits an emoji", () => {
    const out = quoteExcerpt("😀".repeat(MESSAGE_QUOTE_EXCERPT_MAX + 1));
    expect(Array.from(out)).toHaveLength(MESSAGE_QUOTE_EXCERPT_MAX);
    expect(out).toBe("😀".repeat(MESSAGE_QUOTE_EXCERPT_MAX - 1) + "…");
    // No lone surrogate halves.
    expect(out).toMatch(/^(?:😀)+…$/u);
  });

  it("keeps or drops an emoji at the cut whole, never half of it", () => {
    const loneSurrogate =
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
    const max = MESSAGE_QUOTE_EXCERPT_MAX;
    // Emoji as the last kept character (code point max - 1).
    const kept = quoteExcerpt("a".repeat(max - 2) + "😀" + "tail");
    expect(kept).toBe("a".repeat(max - 2) + "😀…");
    // Emoji as code point max: the ellipsis takes its place. A cut by
    // UTF-16 units would have kept its first half here.
    const dropped = quoteExcerpt("a".repeat(max - 1) + "😀" + "tail");
    expect(dropped).toBe("a".repeat(max - 1) + "…");
    // Emoji exactly at the end of a text of max code points: no cut.
    const whole = quoteExcerpt("a".repeat(max - 1) + "😀");
    expect(whole).toBe("a".repeat(max - 1) + "😀");
    for (const out of [kept, dropped, whole]) {
      expect(out).not.toMatch(loneSurrogate);
      expect(Array.from(out)).toHaveLength(max);
    }
  });
});

// UX phase B6: a teammate's message sits on the team's side of the thread.
describe("toMessageView fromSide", () => {
  function message(
    kind: "USER" | "SYSTEM",
    role: "TALENT" | "PRODUCER" | null,
  ): MessageWithFromUser {
    return {
      id: "m1",
      threadId: "t1",
      kind,
      body: "Hello",
      fromId: role ? "u1" : null,
      flagged: false,
      systemEventType: kind === "SYSTEM" ? "booking.cancelled" : null,
      systemParams: null,
      bookingId: null,
      createdAt: new Date("2026-12-21T10:00:00.000Z"),
      from: role
        ? ({
            role,
            talentProfile: null,
            producerProfile:
              role === "PRODUCER"
                ? { id: "pr-team", companyName: "Team Co" }
                : null,
          } as unknown as MessageWithFromUser["from"])
        : null,
    } as unknown as MessageWithFromUser;
  }

  it("is the sender's side for a USER message", () => {
    expect(toMessageView(message("USER", "PRODUCER")).fromSide).toBe(
      "PRODUCER",
    );
    expect(toMessageView(message("USER", "TALENT")).fromSide).toBe("TALENT");
  });

  it("is null for SYSTEM lines and a sender who is gone", () => {
    expect(toMessageView(message("SYSTEM", null)).fromSide).toBeNull();
    expect(toMessageView(message("USER", null)).fromSide).toBeNull();
  });

  it("names the producer profile behind a producer's message (fromProducerId), so the talent can block whoever wrote", () => {
    expect(toMessageView(message("USER", "PRODUCER")).fromProducerId).toBe(
      "pr-team",
    );
    expect(toMessageView(message("USER", "TALENT")).fromProducerId).toBeNull();
    expect(
      toMessageView(message("SYSTEM", "PRODUCER")).fromProducerId,
    ).toBeNull();
  });
});

// =============================================================================
// Update 5: edited and deleted messages, and the edit window.
// =============================================================================

describe("toMessageView, edited and deleted (Update 5)", () => {
  const sentAt = new Date("2026-12-30T10:00:00.000Z");

  function own(overrides: Partial<MessageWithFromUser> = {}) {
    return {
      id: "m1",
      threadId: "t1",
      kind: "USER",
      body: "Call me tomorrow",
      fromId: "u-talent",
      flagged: true,
      systemEventType: null,
      systemParams: null,
      bookingId: null,
      clientMessageId: "client-1",
      createdAt: sentAt,
      editedAt: null,
      deletedAt: null,
      deletedBody: null,
      replyTo: {
        id: "m0",
        kind: "USER",
        body: "When can you talk?",
        fromId: "u-prod",
        systemEventType: null,
        systemParams: null,
        from: { role: "PRODUCER" },
        deletedAt: null,
      },
      from: {
        role: "TALENT",
        talentProfile: { displayName: "Sara" },
        producerProfile: null,
      },
      ...overrides,
    } as unknown as MessageWithFromUser;
  }

  it("shows a deleted message as the deleted line in the reader's language, with no flag, no quote and no text", () => {
    const deleted = own({
      body: "",
      deletedAt: new Date("2026-12-30T10:20:00.000Z"),
    });
    const en = toMessageView(deleted, TALENT_EN, "u-prod", sentAt);
    expect(en).toMatchObject({
      body: "This message was deleted",
      flagged: false,
      replyTo: null,
      deletedAt: "2026-12-30T10:20:00.000Z",
      editableUntil: null,
    });
    const ar = toMessageView(deleted, PRODUCER_AR, "u-prod", sentAt);
    expect(ar.body).toBe("تم حذف هذه الرسالة");
    // No viewer (a send's answer): English.
    expect(toMessageView(deleted).body).toBe("This message was deleted");
    expect(JSON.stringify(en)).not.toContain("Call me tomorrow");
  });

  it("never shows a deleted message's text, even if a row still had it in body", () => {
    const stale = own({ deletedAt: new Date() });
    expect(toMessageView(stale, TALENT_EN).body).toBe(
      "This message was deleted",
    );
  });

  it("carries editedAt, and the new text as the body", () => {
    const edited = own({
      body: "Call me on Sunday",
      editedAt: new Date("2026-12-30T10:05:00.000Z"),
    });
    expect(toMessageView(edited, TALENT_EN, "u-talent", sentAt)).toMatchObject({
      body: "Call me on Sunday",
      editedAt: "2026-12-30T10:05:00.000Z",
      deletedAt: null,
    });
  });

  it("gives editableUntil on the reader's own message while the window is open", () => {
    const end = new Date(
      sentAt.getTime() + MESSAGE_EDIT_WINDOW_MINUTES * 60_000,
    );
    const justBefore = new Date(end.getTime() - 1);
    expect(
      toMessageView(own(), TALENT_EN, "u-talent", justBefore).editableUntil,
    ).toBe(end.toISOString());
    // At the end of the window, and after, it is closed.
    expect(
      toMessageView(own(), TALENT_EN, "u-talent", end).editableUntil,
    ).toBeNull();
    // Someone else's message: never.
    expect(
      toMessageView(own(), TALENT_EN, "u-prod", justBefore).editableUntil,
    ).toBeNull();
  });

  it("gives no editableUntil on a SYSTEM line, a deleted message or a moderated one", () => {
    const now = sentAt;
    expect(
      editableUntilFor(
        { kind: "SYSTEM", fromId: "u-talent", body: "x", createdAt: sentAt },
        "u-talent",
        now,
      ),
    ).toBeNull();
    expect(
      editableUntilFor(
        {
          kind: "USER",
          fromId: "u-talent",
          body: "",
          createdAt: sentAt,
          deletedAt: new Date(),
        },
        "u-talent",
        now,
      ),
    ).toBeNull();
    expect(
      editableUntilFor(
        {
          kind: "USER",
          fromId: "u-talent",
          body: "[hidden]",
          createdAt: sentAt,
        },
        "u-talent",
        now,
      ),
    ).toBeNull();
  });

  it("agrees with the window's start: a message sent right after editableSentAfter(now) is editable", () => {
    const now = new Date("2026-12-30T12:00:00.000Z");
    const start = editableSentAfter(now);
    expect(editWindowEnd(start).getTime()).toBe(now.getTime());
    const inside = new Date(start.getTime() + 1);
    expect(
      editableUntilFor(
        { kind: "USER", fromId: "u1", body: "hi", createdAt: inside },
        "u1",
        now,
      ),
    ).not.toBeNull();
    expect(
      editableUntilFor(
        { kind: "USER", fromId: "u1", body: "hi", createdAt: start },
        "u1",
        now,
      ),
    ).toBeNull();
  });

  it("previews a deleted last message as the deleted line (messageBodyFor)", () => {
    expect(
      messageBodyFor(
        {
          kind: "USER",
          body: "",
          systemEventType: null,
          systemParams: null,
          deletedAt: new Date(),
        },
        PRODUCER_AR,
      ),
    ).toBe("تم حذف هذه الرسالة");
  });
});
