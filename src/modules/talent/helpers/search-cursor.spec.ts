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
/** A cuid-shaped talent id. */
const ID = "cmb4readyfirst0000000001";

describe("decodeTalentSearchCursor — no tab", () => {
  it("keeps today's {id} cursor", () => {
    expect(decodeTalentSearchCursor(undefined, undefined)).toEqual({
      kind: "PLAIN",
      cursorId: undefined,
    });
    expect(
      decodeTalentSearchCursor(encodeCursor({ id: ID }), undefined),
    ).toEqual({ kind: "PLAIN", cursorId: ID });
  });

  it("rejects a ready-first cursor", () => {
    const cursor = encodeTalentSearchCursor(
      { id: ID, lastActiveAt: AT, readyTabs: [] },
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
        { id: ID, lastActiveAt: AT, readyTabs },
        "ACTING",
      );
      expect(decodeTalentSearchCursor(cursor, "ACTING")).toEqual({
        kind: "READY_FIRST",
        tab: "ACTING",
        ready: readyTabs?.includes("ACTING") ?? false,
        after: { lastActiveAt: AT, id: ID },
      });
    }
  });

  it.each<[string, string]>([
    ["a pre-B4 {id} cursor", encodeCursor({ id: ID })],
    [
      "another tab's cursor",
      encodeTalentSearchCursor(
        { id: ID, lastActiveAt: AT, readyTabs: [] },
        "MODELING",
      ),
    ],
    [
      "a non-boolean group",
      encodeCursor({
        id: ID,
        sortValue: AT.toISOString(),
        readyTab: "ACTING",
        ready: "yes",
      } as never),
    ],
    [
      "an unreadable sort value",
      encodeCursor({
        id: ID,
        sortValue: "not a date",
        readyTab: "ACTING",
        ready: true,
      } as never),
    ],
    ["garbage", "%%%"],
    ...(
      [
        ["a 5-digit year string", "99999"],
        ["an extended +year", "+010000-01-01T00:00:00.000Z"],
        ["a negative year", "-000001-01-01T00:00:00.000Z"],
        ["the largest JS date", "+275760-09-13T00:00:00.000Z"],
        ["year 0000", "0000-01-01T00:00:00.000Z"],
        ["an impossible day", "2026-02-30T00:00:00.000Z"],
        ["a date without time", "2026-01-01"],
        ["an offset instead of Z", "2026-01-01T00:00:00.000+02:00"],
        ["a number", 5],
      ] as const
    ).map(
      ([label, sortValue]) =>
        [
          `a cursor with ${label} as its time`,
          encodeCursor({
            id: ID,
            sortValue,
            readyTab: "ACTING",
            ready: true,
          } as never),
        ] as [string, string],
    ),
    [
      "an id holding a NUL",
      encodeCursor({
        id: "a\u0000b",
        sortValue: AT.toISOString(),
        readyTab: "ACTING",
        ready: true,
      } as never),
    ],
    [
      "an id not shaped like a cuid",
      encodeCursor({
        id: "T1-with-dashes",
        sortValue: AT.toISOString(),
        readyTab: "ACTING",
        ready: true,
      } as never),
    ],
  ])("rejects %s with a 400", (_label, cursor) => {
    expect(() => decodeTalentSearchCursor(cursor, "ACTING")).toThrow(
      ValidationError,
    );
  });
});

describe("decodeTalentSearchCursor — id shape on the plain path", () => {
  it("rejects a plain cursor whose id is not a cuid (a NUL would 500 in Postgres)", () => {
    expect(() =>
      decodeTalentSearchCursor(encodeCursor({ id: "a\u0000b" }), undefined),
    ).toThrow(ValidationError);
  });

  it("accepts the last year Postgres and Prisma both take", () => {
    const at = "9999-12-31T23:59:59.999Z";
    const cursor = encodeCursor({
      id: ID,
      sortValue: at,
      readyTab: "ACTING",
      ready: false,
    } as never);
    expect(decodeTalentSearchCursor(cursor, "ACTING")).toMatchObject({
      after: { lastActiveAt: new Date(at), id: ID },
    });
  });
});

describe("encodeTalentSearchCursor", () => {
  it("mints today's {id} without a tab", () => {
    expect(
      encodeTalentSearchCursor(
        { id: ID, lastActiveAt: AT, readyTabs: ["ACTING"] },
        undefined,
      ),
    ).toBe(encodeCursor({ id: ID }));
  });
});
