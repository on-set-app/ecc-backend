import {
  ListThreadsQuery,
  MarkAllThreadsReadInput,
  MessageView,
  PinThreadInput,
  SendMessageInput,
  THREAD_SEARCH_MAX_LENGTH,
} from "./messaging";

// UX phase B2 — inbox filters, reply input, and the old shapes still parsing.

describe("ListThreadsQuery (UX phase B2)", () => {
  it.each(["true", "false"])("takes unread=%s and pinned=%s", (flag) => {
    const parsed = ListThreadsQuery.parse({ unread: flag, pinned: flag });
    expect(parsed).toMatchObject({ unread: flag, pinned: flag });
  });

  it.each(["1", "yes", "TRUE", ""])("refuses the flag value %p", (flag) => {
    expect(ListThreadsQuery.safeParse({ unread: flag }).success).toBe(false);
    expect(ListThreadsQuery.safeParse({ pinned: flag }).success).toBe(false);
  });

  it("trims q, keeps Arabic as typed, and lets a blank q through as empty", () => {
    expect(ListThreadsQuery.parse({ q: "  استوديو النيل " }).q).toBe(
      "استوديو النيل",
    );
    expect(ListThreadsQuery.parse({ q: "   " }).q).toBe("");
  });

  it("refuses a q longer than the maximum after trimming", () => {
    const max = "x".repeat(THREAD_SEARCH_MAX_LENGTH);
    expect(ListThreadsQuery.safeParse({ q: ` ${max} ` }).success).toBe(true);
    expect(ListThreadsQuery.safeParse({ q: `${max}x` }).success).toBe(false);
  });

  it("still parses the pre-B2 query", () => {
    expect(
      ListThreadsQuery.parse({ state: "all", status: "PENDING", limit: "5" }),
    ).toEqual({ state: "all", status: "PENDING", limit: 5 });
  });
});

describe("SendMessageInput reply (UX phase B2)", () => {
  it("takes an absent or null replyToMessageId as not a reply", () => {
    expect(SendMessageInput.parse({ body: "hi" }).replyToMessageId).toBe(
      undefined,
    );
    expect(
      SendMessageInput.parse({ body: "hi", replyToMessageId: null })
        .replyToMessageId,
    ).toBeNull();
  });

  it.each([
    ["empty", ""],
    ["blank", "   "],
    ["too long", "m".repeat(65)],
    ["not a string", 42],
  ])("refuses a %s replyToMessageId", (_what, value) => {
    expect(
      SendMessageInput.safeParse({ body: "hi", replyToMessageId: value })
        .success,
    ).toBe(false);
  });
});

describe("empty bodies (UX phase B2)", () => {
  it.each([
    ["PinThreadInput", PinThreadInput],
    ["MarkAllThreadsReadInput", MarkAllThreadsReadInput],
  ])("%s takes {} and refuses any key", (_name, schema) => {
    expect(schema.safeParse({}).success).toBe(true);
    expect(schema.safeParse({ all: true }).success).toBe(false);
  });
});

describe("MessageView (UX phase B2)", () => {
  it("still parses a message without replyTo (older server rows)", () => {
    const old = {
      id: "m1",
      threadId: "th1",
      kind: "USER",
      body: "hello",
      fromId: "u1",
      fromDisplayName: "Sara",
      flagged: false,
      systemEventType: null,
      bookingId: null,
      createdAt: "2026-12-21T10:00:00.000Z",
    };
    expect(MessageView.safeParse(old).success).toBe(true);
    expect(MessageView.safeParse({ ...old, replyTo: null }).success).toBe(true);
  });
});

describe("SendMessageInput clientMessageId", () => {
  it("is optional and takes null", () => {
    expect(SendMessageInput.parse({ body: "hi" }).clientMessageId).toBe(
      undefined,
    );
    expect(
      SendMessageInput.parse({ body: "hi", clientMessageId: null })
        .clientMessageId,
    ).toBeNull();
  });

  it("takes a UUID and other 8–64 character ids of letters, digits, - and _", () => {
    for (const id of [
      "6f1c2a7e-0b4d-4f1e-9a51-3c2d1e0f9a88",
      "abcd_1234",
      "a".repeat(64),
    ]) {
      expect(
        SendMessageInput.parse({ body: "hi", clientMessageId: id })
          .clientMessageId,
      ).toBe(id);
    }
  });

  it("refuses ids that are too short, too long or have other characters", () => {
    for (const id of [
      "short",
      "a".repeat(65),
      "has space 123",
      "émoji-1234",
      "",
    ]) {
      expect(
        SendMessageInput.safeParse({ body: "hi", clientMessageId: id }).success,
      ).toBe(false);
    }
  });
});
