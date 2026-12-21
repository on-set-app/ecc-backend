import { ValidationError } from "../../../common/errors/app-error";
import { encodeCursor } from "../../../common/pagination/cursor";

import {
  decodeTalentSearchCursor,
  encodeTalentSearchCursor,
} from "./search-cursor";

// =============================================================================
// Talent profile phase (B4) — producer talent search cursors: today's `{id}`
// without a tab, a group-and-keyset cursor in the ready-first order, and a
// clean 400 (never a reinterpretation) for a cursor of the other kind.
// =============================================================================

const AT = new Date("2026-12-19T10:00:00.000Z");

describe("decodeTalentSearchCursor — no tab", () => {
  it("keeps today's {id} cursor", () => {
    expect(decodeTalentSearchCursor(undefined, undefined)).toEqual({
      kind: "PLAIN",
      cursorId: undefined,
    });
    expect(
      decodeTalentSearchCursor(encodeCursor({ id: "t1" }), undefined),
    ).toEqual({ kind: "PLAIN", cursorId: "t1" });
  });

  it("rejects a ready-first cursor", () => {
    const cursor = encodeTalentSearchCursor(
      { id: "t1", lastActiveAt: AT, readyTabs: [] },
      "ACTING",
    );
    expect(() => decodeTalentSearchCursor(cursor, undefined)).toThrow(
      ValidationError,
    );
  });
});

describe("decodeTalentSearchCursor — with a tab", () => {
  it("starts in the ready group", () => {
    expect(decodeTalentSearchCursor(undefined, "ACTING")).toEqual({
      kind: "READY_FIRST",
      tab: "ACTING",
      ready: true,
    });
  });

  it("round-trips the group and keyset position", () => {
    for (const readyTabs of [["ACTING"], [], null]) {
      const cursor = encodeTalentSearchCursor(
        { id: "t1", lastActiveAt: AT, readyTabs },
        "ACTING",
      );
      expect(decodeTalentSearchCursor(cursor, "ACTING")).toEqual({
        kind: "READY_FIRST",
        tab: "ACTING",
        ready: readyTabs?.includes("ACTING") ?? false,
        after: { lastActiveAt: AT, id: "t1" },
      });
    }
  });

  it.each([
    ["a pre-B4 {id} cursor", encodeCursor({ id: "t1" })],
    [
      "another tab's cursor",
      encodeTalentSearchCursor(
        { id: "t1", lastActiveAt: AT, readyTabs: [] },
        "MODELING",
      ),
    ],
    [
      "a non-boolean group",
      encodeCursor({
        id: "t1",
        sortValue: AT.toISOString(),
        readyTab: "ACTING",
        ready: "yes",
      } as never),
    ],
    [
      "an unreadable sort value",
      encodeCursor({
        id: "t1",
        sortValue: "not a date",
        readyTab: "ACTING",
        ready: true,
      } as never),
    ],
    ["garbage", "%%%"],
  ])("rejects %s with a 400", (_label, cursor) => {
    expect(() => decodeTalentSearchCursor(cursor, "ACTING")).toThrow(
      ValidationError,
    );
  });
});

describe("encodeTalentSearchCursor", () => {
  it("mints today's {id} without a tab", () => {
    expect(
      encodeTalentSearchCursor(
        { id: "t1", lastActiveAt: AT, readyTabs: ["ACTING"] },
        undefined,
      ),
    ).toBe(encodeCursor({ id: "t1" }));
  });
});
