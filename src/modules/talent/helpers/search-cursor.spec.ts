import { ValidationError } from "../../../common/errors/app-error";
import { encodeCursor } from "../../../common/pagination/cursor";
import { orderKeys, type SearchOrder } from "../search/search-sql";

import {
  decodeTalentSearchCursor,
  encodeTalentSearchCursor,
  orderSignature,
} from "./search-cursor";

// =============================================================================
// Producer talent search cursors. Talent search phase: a cursor names its
// order and carries the last row's position in it. Cursors minted before the
// phase (`{id}`, and B4's ready-first one) still resume in the order they were
// minted for. Anything else, or a cursor of another order, is a clean 400,
// never a reinterpretation.
// =============================================================================

const AT = new Date("2026-12-19T10:00:00.000Z");
/** A cuid-shaped talent id. */
const ID = "cmb4readyfirst0000000001";

const PLAIN: SearchOrder = { sort: "DEFAULT", maybe: false, readyTabs: null };
const ACTING: SearchOrder = {
  sort: "DEFAULT",
  maybe: false,
  readyTabs: ["ACTING"],
};
const BEST: SearchOrder = { sort: "BEST_FIT", maybe: true, readyTabs: "ANY" };

const decode = (cursor: string | undefined, order: SearchOrder) =>
  decodeTalentSearchCursor(cursor, order, orderKeys(order, []));
const encode = (order: SearchOrder, position: (number | string | Date)[]) =>
  encodeTalentSearchCursor(order, orderKeys(order, []), position);
/** A B4 ready-first cursor as the server minted it before this phase. */
const readyFirst = (fields: Record<string, unknown>) =>
  encodeCursor({
    id: ID,
    sortValue: AT.toISOString(),
    readyTab: "ACTING",
    ready: true,
    ...fields,
  } as never);

describe("orderSignature", () => {
  it("names the sort, the maybe tier and the tabs, tabs in a stable order", () => {
    expect(orderSignature(PLAIN)).toBe("D.0.-");
    expect(orderSignature(BEST)).toBe("B.1.*");
    expect(
      orderSignature({
        sort: "RECENT",
        maybe: false,
        readyTabs: ["MODELING", "ACTING"],
      }),
    ).toBe(
      orderSignature({
        sort: "RECENT",
        maybe: false,
        readyTabs: ["ACTING", "MODELING"],
      }),
    );
  });
});

describe("decodeTalentSearchCursor — this phase's cursors", () => {
  it("starts at the top without a cursor", () => {
    expect(decode(undefined, PLAIN)).toEqual({ kind: "START" });
  });

  it.each<[string, SearchOrder, (number | string | Date)[]]>([
    ["the plain order", PLAIN, [AT, ID]],
    ["ready first", ACTING, [1, AT, ID]],
    ["best fit with maybes", BEST, [0, 1, 87, AT, ID]],
  ])("round-trips the position in %s", (_label, order, position) => {
    expect(decode(encode(order, position), order)).toEqual({
      kind: "AFTER",
      after: position,
    });
  });

  it("answers 400 to a cursor of another order", () => {
    const cursor = encode(ACTING, [1, AT, ID]);
    for (const order of [
      PLAIN,
      BEST,
      { ...ACTING, maybe: true },
      { ...ACTING, sort: "BEST_FIT" as const },
      { ...ACTING, readyTabs: ["MODELING" as const] },
    ]) {
      expect(() => decode(cursor, order)).toThrow(
        "Cursor does not match the requested sort",
      );
    }
  });

  it.each<[string, unknown[]]>([
    ["too few keys", [AT.toISOString(), ID]],
    ["a rank that is not 0 or 1", [2, AT.toISOString(), ID]],
    ["a time that is not exact ISO", [1, "2026-12-19", ID]],
    [
      "a last key that is not the id",
      [1, AT.toISOString(), ID.replace("1", "2")],
    ],
    ["an id not shaped like a cuid", [1, AT.toISOString(), "T1-with-dashes"]],
  ])("answers 400 to %s", (_label, k) => {
    const cursor = encodeCursor({ id: ID, o: "D.0.ACTING", k } as never);
    expect(() => decode(cursor, ACTING)).toThrow(ValidationError);
  });

  it("answers 400 to a completeness out of range", () => {
    const cursor = encodeCursor({
      id: ID,
      o: "B.1.*",
      k: [0, 1, 1001, AT.toISOString(), ID],
    } as never);
    expect(() => decode(cursor, BEST)).toThrow(ValidationError);
  });
});

describe("decodeTalentSearchCursor — cursors minted before this phase", () => {
  it("resumes an {id} cursor after that row, in the plain order only", () => {
    expect(decode(encodeCursor({ id: ID }), PLAIN)).toEqual({
      kind: "AFTER_ID",
      id: ID,
    });
    for (const order of [ACTING, BEST, { ...PLAIN, sort: "RECENT" as const }]) {
      expect(() => decode(encodeCursor({ id: ID }), order)).toThrow(
        ValidationError,
      );
    }
  });

  it("resumes B4's ready-first cursor in the group and place it left off", () => {
    expect(decode(readyFirst({ ready: true }), ACTING)).toEqual({
      kind: "AFTER",
      after: [0, AT, ID],
    });
    expect(decode(readyFirst({ ready: false }), ACTING)).toEqual({
      kind: "AFTER",
      after: [1, AT, ID],
    });
  });

  it("accepts the last year Postgres and Prisma both take", () => {
    const at = "9999-12-31T23:59:59.999Z";
    expect(decode(readyFirst({ sortValue: at }), ACTING)).toEqual({
      kind: "AFTER",
      after: [0, new Date(at), ID],
    });
  });

  it.each<[string, string, SearchOrder]>([
    ["a ready-first cursor without a tab", readyFirst({}), PLAIN],
    ["another tab's cursor", readyFirst({ readyTab: "MODELING" }), ACTING],
    [
      "a ready-first cursor under several tabs",
      readyFirst({}),
      { ...ACTING, readyTabs: ["ACTING", "MODELING"] },
    ],
    ["a non-boolean group", readyFirst({ ready: "yes" }), ACTING],
    [
      "an unreadable sort value",
      readyFirst({ sortValue: "not a date" }),
      ACTING,
    ],
    ["garbage", "%%%", ACTING],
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
          readyFirst({ sortValue }),
          ACTING,
        ] as [string, string, SearchOrder],
    ),
    ["an id holding a NUL", readyFirst({ id: "a\u0000b" }), ACTING],
    [
      "an id not shaped like a cuid",
      readyFirst({ id: "T1-with-dashes" }),
      ACTING,
    ],
    // A NUL in the id would 500 in Postgres.
    [
      "a plain cursor with a NUL in its id",
      encodeCursor({ id: "a\u0000b" }),
      PLAIN,
    ],
  ])("answers 400 to %s", (_label, cursor, order) => {
    expect(() => decode(cursor, order)).toThrow(ValidationError);
  });
});

describe("encodeTalentSearchCursor", () => {
  it("writes times as ISO and the id last, beside the order", () => {
    expect(
      JSON.parse(
        Buffer.from(encode(ACTING, [0, AT, ID]), "base64url").toString("utf8"),
      ),
    ).toEqual({ id: ID, o: "D.0.ACTING", k: [0, AT.toISOString(), ID] });
  });
});
