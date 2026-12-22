import type { ProfileTab } from "@shared";

import { ValidationError } from "../../../common/errors/app-error";
import {
  decodeCursor,
  encodeCursor,
  exactIsoTime,
  type CursorPayload,
} from "../../../common/pagination/cursor";

// =============================================================================
// Producer talent search cursors (talent profile phase, B4).
// -----------------------------------------------------------------------------
// Without a tab (no category, or one that opens no tab) the cursor is today's
// `{id}`, resumed by Prisma's cursor in (lastActiveAt desc, id desc).
//
// With a category that opens a tab, talent ready for it come first. The
// cursor then names its group and carries its own keyset position:
//   { id, sortValue: lastActiveAt ISO, readyTab, ready }
// so a page resumes in the right group at the right place even if the last
// row's readiness changed since it was served. A cursor without those keys
// (minted before B4, or under another filter) is 400 VALIDATION_FAILED, never
// reinterpreted: resuming a plain cursor in the ready-first order would skip
// or repeat rows (the discovery feed's rule for a cursor of another sort).
// A cursor is client input: its id must have the cuid shape and its time
// must be an exact ISO datetime, or it is 400 too, before any query runs.
// =============================================================================

/** Where a search page starts. */
export type TalentSearchPosition =
  | { readonly kind: "PLAIN"; readonly cursorId?: string }
  | ReadyFirstPosition;

export interface ReadyFirstPosition {
  readonly kind: "READY_FIRST";
  readonly tab: ProfileTab;
  /** The group the page starts in. */
  readonly ready: boolean;
  /** Resume strictly after this row; absent at the start of the group. */
  readonly after?: { readonly lastActiveAt: Date; readonly id: string };
}

interface ReadyFirstCursor extends CursorPayload {
  readonly readyTab?: unknown;
  readonly ready?: unknown;
}

const MISMATCH = "Cursor does not match the requested sort";
const INVALID = "Invalid pagination cursor";

/** cuid ids are lowercase alphanumerics (as client-link.signer checks). */
const TALENT_ID_RE = /^[a-z0-9]{20,40}$/;

/** `tab`: the profile tab the search's category opens, if any. */
export function decodeTalentSearchCursor(
  cursor: string | undefined,
  tab: ProfileTab | undefined,
): TalentSearchPosition {
  const decoded = decodeCursor(cursor) as ReadyFirstCursor | undefined;
  if (decoded && !TALENT_ID_RE.test(decoded.id)) {
    throw new ValidationError(INVALID);
  }
  if (tab === undefined) {
    if (decoded && ("ready" in decoded || "readyTab" in decoded)) {
      throw new ValidationError(MISMATCH);
    }
    return { kind: "PLAIN", cursorId: decoded?.id };
  }
  if (!decoded) return { kind: "READY_FIRST", tab, ready: true };
  const lastActiveAt = exactIsoTime(decoded.sortValue);
  if (
    decoded.readyTab !== tab ||
    typeof decoded.ready !== "boolean" ||
    lastActiveAt === undefined
  ) {
    throw new ValidationError(MISMATCH);
  }
  return {
    kind: "READY_FIRST",
    tab,
    ready: decoded.ready,
    after: { lastActiveAt, id: decoded.id },
  };
}

/** The cursor after `row`, the last row of a page. */
export function encodeTalentSearchCursor(
  row: {
    readonly id: string;
    readonly lastActiveAt: Date;
    readonly readyTabs?: readonly string[] | null;
  },
  tab: ProfileTab | undefined,
): string {
  if (tab === undefined) return encodeCursor({ id: row.id });
  const payload: ReadyFirstCursor = {
    id: row.id,
    sortValue: row.lastActiveAt.toISOString(),
    readyTab: tab,
    ready: (row.readyTabs ?? []).includes(tab),
  };
  return encodeCursor(payload);
}
