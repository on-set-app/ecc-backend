import { ValidationError } from "../../common/errors/app-error";
import { encodeCursor } from "../../common/pagination/cursor";

import {
  decodeThreadListCursor,
  encodeThreadListCursor,
} from "./thread-list-cursor";

// UX phase B2 — the inbox cursor carries the last row's position.

const ID = "ckthread0000000000000001";
const AT = new Date("2026-12-20T10:15:30.123Z");
const PINNED = new Date("2026-12-21T08:00:00.000Z");

const raw = (payload: unknown) =>
  Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");

describe("thread list cursor", () => {
  it("round-trips an unpinned position", () => {
    const cursor = encodeThreadListCursor({
      id: ID,
      pinnedAt: null,
      lastMessageAt: AT,
    });
    expect(decodeThreadListCursor(cursor)).toEqual({
      kind: "POSITION",
      position: { id: ID, pinnedAt: null, lastMessageAt: AT },
    });
  });

  it("round-trips a pinned position", () => {
    const cursor = encodeThreadListCursor({
      id: ID,
      pinnedAt: PINNED,
      lastMessageAt: AT,
    });
    expect(decodeThreadListCursor(cursor)).toEqual({
      kind: "POSITION",
      position: { id: ID, pinnedAt: PINNED, lastMessageAt: AT },
    });
  });

  it("is undefined without a cursor", () => {
    expect(decodeThreadListCursor(undefined)).toBeUndefined();
    expect(decodeThreadListCursor("")).toBeUndefined();
  });

  it("reads a cursor minted before B2 ({id} alone) as LEGACY", () => {
    expect(decodeThreadListCursor(encodeCursor({ id: ID }))).toEqual({
      kind: "LEGACY",
      id: ID,
    });
  });

  it.each([
    ["not base64 JSON", "%%%"],
    ["no id", raw({ sortValue: AT.toISOString(), pinnedAt: null })],
    ["an id that is not a cuid", raw({ id: "x' OR 1=1 --" })],
    [
      "a sortValue that is not exact ISO",
      raw({ id: ID, sortValue: "2026-12-20", pinnedAt: null }),
    ],
    [
      "an extended-year sortValue",
      raw({ id: ID, sortValue: "+200000-01-01T00:00:00.000Z", pinnedAt: null }),
    ],
    [
      "a year-0 sortValue",
      raw({ id: ID, sortValue: "0000-01-01T00:00:00.000Z", pinnedAt: null }),
    ],
    ["a numeric sortValue", raw({ id: ID, sortValue: 1, pinnedAt: null })],
    [
      "a pinnedAt that is not a time",
      raw({ id: ID, sortValue: AT.toISOString(), pinnedAt: "yes" }),
    ],
    ["a pinnedAt without sortValue", raw({ id: ID, pinnedAt: null })],
    [
      "a sortValue without pinnedAt",
      raw({ id: ID, sortValue: AT.toISOString() }),
    ],
  ])("refuses %s with 400 VALIDATION_FAILED", (_what, cursor) => {
    expect(() => decodeThreadListCursor(cursor)).toThrow(ValidationError);
  });
});
