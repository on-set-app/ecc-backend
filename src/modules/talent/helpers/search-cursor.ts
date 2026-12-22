import type { ProfileTab } from "@shared";

import { ValidationError } from "../../../common/errors/app-error";
import {
  decodeCursor,
  encodeCursor,
  exactIsoTime,
  type CursorPayload,
} from "../../../common/pagination/cursor";
import type {
  OrderKey,
  OrderPosition,
  SearchOrder,
} from "../search/search-sql";

// =============================================================================
// Producer talent search cursors.
// -----------------------------------------------------------------------------
// Talent search phase: a cursor names its order and carries the last row's
// position in it, one value per order key (search/search-sql.ts):
//   { id, o: "<sort>.<maybe>.<tabs>", k: [ …values ] }
// so a page resumes exactly after that row even if the row has changed since
// (its readiness, its completeness, its last activity). A cursor of another
// order is 400 VALIDATION_FAILED, never reinterpreted: resuming it would skip
// or repeat rows (the discovery feed's rule for a cursor of another sort).
//
// Cursors minted before this phase still resume, in the order they were
// minted for (the order a request without the new keys still gets):
//   * `{id}` (no tab): resumed after that row's place;
//   * B4's ready-first `{ id, sortValue, readyTab, ready }`.
// A cursor is client input: its id must have the cuid shape and every value
// the type its key needs, or it is 400 too, before any query runs.
// =============================================================================

/** Where a search page starts. */
export type TalentSearchStart =
  | { readonly kind: "START" }
  | { readonly kind: "AFTER"; readonly after: OrderPosition }
  /** A pre-phase `{id}` cursor: after that row, wherever it now sits. */
  | { readonly kind: "AFTER_ID"; readonly id: string };

interface SearchCursor extends CursorPayload {
  readonly o?: unknown;
  readonly k?: unknown;
  // B4's ready-first cursor.
  readonly readyTab?: unknown;
  readonly ready?: unknown;
}

const MISMATCH = "Cursor does not match the requested sort";
const INVALID = "Invalid pagination cursor";

/** cuid ids are lowercase alphanumerics (as client-link.signer checks). */
const TALENT_ID_RE = /^[a-z0-9]{20,40}$/;

const SORT_LETTER = { DEFAULT: "D", BEST_FIT: "B", RECENT: "R" } as const;

/** The order a cursor belongs to, as a short stable string. */
export function orderSignature(order: SearchOrder): string {
  const tabs =
    order.readyTabs === null
      ? "-"
      : order.readyTabs === "ANY"
        ? "*"
        : [...order.readyTabs].sort().join("+");
  return `${SORT_LETTER[order.sort]}.${order.maybe ? 1 : 0}.${tabs}`;
}

/** The cursor after a row at `position`, the last row of a page. */
export function encodeTalentSearchCursor(
  order: SearchOrder,
  keys: readonly OrderKey[],
  position: OrderPosition,
): string {
  const values = keys.map((key, i) =>
    key.kind === "time"
      ? (position[i] as Date).toISOString()
      : (position[i] as number | string),
  );
  const payload: SearchCursor = {
    id: values[values.length - 1] as string,
    o: orderSignature(order),
    k: values,
  };
  return encodeCursor(payload);
}

/** One cursor value as its key needs it, or undefined. */
function keyValue(
  key: OrderKey,
  value: unknown,
): number | string | Date | undefined {
  switch (key.kind) {
    case "rank":
      return value === 0 || value === 1 ? value : undefined;
    case "int":
      return typeof value === "number" &&
        Number.isInteger(value) &&
        value >= 0 &&
        value <= 1000
        ? value
        : undefined;
    case "time":
      return exactIsoTime(value);
    case "id":
      return typeof value === "string" && TALENT_ID_RE.test(value)
        ? value
        : undefined;
  }
}

/** Where a page starts, from the request's cursor and order. */
export function decodeTalentSearchCursor(
  cursor: string | undefined,
  order: SearchOrder,
  keys: readonly OrderKey[],
): TalentSearchStart {
  const decoded = decodeCursor(cursor) as SearchCursor | undefined;
  if (!decoded) return { kind: "START" };
  if (!TALENT_ID_RE.test(decoded.id)) throw new ValidationError(INVALID);

  if ("o" in decoded || "k" in decoded) {
    if (decoded.o !== orderSignature(order)) {
      throw new ValidationError(MISMATCH);
    }
    const raw = decoded.k;
    if (!Array.isArray(raw) || raw.length !== keys.length) {
      throw new ValidationError(INVALID);
    }
    const after = keys.map((key, i) => keyValue(key, raw[i]));
    if (
      after.some((value) => value === undefined) ||
      after[after.length - 1] !== decoded.id
    ) {
      throw new ValidationError(INVALID);
    }
    return { kind: "AFTER", after: after as OrderPosition };
  }

  // A cursor minted before this phase: only the order it was minted for.
  if (order.sort !== "DEFAULT" || order.maybe || order.readyTabs === "ANY") {
    throw new ValidationError(MISMATCH);
  }
  const readyFirst = "ready" in decoded || "readyTab" in decoded;
  if (order.readyTabs === null) {
    if (readyFirst) throw new ValidationError(MISMATCH);
    return { kind: "AFTER_ID", id: decoded.id };
  }
  const tab: ProfileTab | undefined =
    order.readyTabs.length === 1 ? order.readyTabs[0] : undefined;
  const lastActiveAt = exactIsoTime(decoded.sortValue);
  if (
    tab === undefined ||
    decoded.readyTab !== tab ||
    typeof decoded.ready !== "boolean" ||
    lastActiveAt === undefined
  ) {
    throw new ValidationError(MISMATCH);
  }
  // DEFAULT with one tab orders by (ready rank, lastActiveAt, id).
  return {
    kind: "AFTER",
    after: [decoded.ready ? 0 : 1, lastActiveAt, decoded.id],
  };
}
