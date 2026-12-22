import { ValidationError } from "../../common/errors/app-error";
import {
  decodeCursor,
  encodeCursor,
  exactIsoTime,
  type CursorPayload,
} from "../../common/pagination/cursor";

// =============================================================================
// Inbox cursors (UX phase B2).
// -----------------------------------------------------------------------------
// The inbox lists pinned threads first (newest pin first), then the rest by
// lastMessageAt; ties go by lastMessageAt, then id, all descending. A cursor
// carries the last row's position in that order:
//   { id, sortValue: lastMessageAt ISO, pinnedAt: ISO | null }
// so the next page starts right after it even if that thread got a message
// or a pin since (rows that moved up are not served twice).
//
// A cursor minted before B2 is `{id}` alone. It is still accepted (an app
// may hold one across the deploy): the service reads that thread's current
// position, as Prisma's id cursor did. A cursor is client input: its id must
// have the cuid shape and its times must be exact ISO datetimes, or it is
// 400 VALIDATION_FAILED before any query runs.
// =============================================================================

/** Where a thread sits in the inbox order, from one side's view. */
export interface ThreadListPosition {
  readonly id: string;
  /** The viewer's pin time; null when the viewer has not pinned it. */
  readonly pinnedAt: Date | null;
  readonly lastMessageAt: Date;
}

export type ThreadListCursor =
  | { readonly kind: "POSITION"; readonly position: ThreadListPosition }
  | { readonly kind: "LEGACY"; readonly id: string };

interface ThreadCursorPayload extends CursorPayload {
  readonly pinnedAt?: unknown;
}

const INVALID = "Invalid pagination cursor";

/** cuid ids are lowercase alphanumerics (as client-link.signer checks). */
const THREAD_ID_RE = /^[a-z0-9]{20,40}$/;

export function decodeThreadListCursor(
  cursor: string | undefined,
): ThreadListCursor | undefined {
  const decoded = decodeCursor(cursor) as ThreadCursorPayload | undefined;
  if (!decoded) return undefined;
  if (!THREAD_ID_RE.test(decoded.id)) throw new ValidationError(INVALID);
  if (!("sortValue" in decoded) && !("pinnedAt" in decoded)) {
    return { kind: "LEGACY", id: decoded.id };
  }
  const lastMessageAt = exactIsoTime(decoded.sortValue);
  const pinnedAt =
    decoded.pinnedAt === null ? null : exactIsoTime(decoded.pinnedAt);
  if (lastMessageAt === undefined || pinnedAt === undefined) {
    throw new ValidationError(INVALID);
  }
  return {
    kind: "POSITION",
    position: { id: decoded.id, pinnedAt, lastMessageAt },
  };
}

export function encodeThreadListCursor(position: ThreadListPosition): string {
  const payload: ThreadCursorPayload = {
    id: position.id,
    sortValue: position.lastMessageAt.toISOString(),
    pinnedAt: position.pinnedAt?.toISOString() ?? null,
  };
  return encodeCursor(payload);
}
