import { UnreadCountResult } from "./notification";

// =============================================================================
// Round 4 C1 — `badge` on GET /v1/notifications/me/unread-count.
// Additive: `unreadCount` keeps its meaning (every unread bell row); `badge`
// is the app-icon number the server owns.
// =============================================================================

describe("UnreadCountResult", () => {
  it("accepts the bell count plus the app-icon badge", () => {
    expect(UnreadCountResult.parse({ unreadCount: 4, badge: 3 })).toEqual({
      unreadCount: 4,
      badge: 3,
    });
  });

  it("accepts a zero badge", () => {
    expect(UnreadCountResult.parse({ unreadCount: 0, badge: 0 }).badge).toBe(0);
  });

  it.each([-1, 1.5, "2", null])("rejects badge %p", (badge) => {
    expect(UnreadCountResult.safeParse({ unreadCount: 0, badge }).success).toBe(
      false,
    );
  });

  it("requires badge on the server side of the contract", () => {
    expect(UnreadCountResult.safeParse({ unreadCount: 2 }).success).toBe(false);
  });
});
