import { ValidationError } from "../errors/app-error";

export interface CursorPayload {
  readonly id: string;
  readonly sortValue?: string | number | null;
}

export function encodeCursor(payload: CursorPayload): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function decodeCursor(
  cursor: string | undefined,
): CursorPayload | undefined {
  if (!cursor) return undefined;
  try {
    const json = Buffer.from(cursor, "base64url").toString("utf8");
    const parsed = JSON.parse(json) as unknown;
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "id" in parsed &&
      typeof (parsed as { id: unknown }).id === "string"
    ) {
      return parsed as CursorPayload;
    }
    throw new Error("cursor payload missing id");
  } catch {
    throw new ValidationError("Invalid pagination cursor");
  }
}

/** toISOString's own shape for years 0000–9999 (no ± extended years). */
const ISO_UTC_RE = /^(\d{4})-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * The time an exact ISO datetime names, or undefined: toISOString's shape,
 * year 0001–9999 (Postgres refuses year 0 and Prisma cannot send beyond
 * 9999), and a real calendar time (it round-trips, so no 02-30). For keyset
 * cursors, whose times are client input.
 */
export function exactIsoTime(value: unknown): Date | undefined {
  if (typeof value !== "string") return undefined;
  const match = ISO_UTC_RE.exec(value);
  if (!match || match[1] === "0000") return undefined;
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) return undefined;
  return time.toISOString() === value ? time : undefined;
}

export interface Page<T> {
  readonly data: readonly T[];
  readonly pageInfo: {
    readonly nextCursor: string | null;
    readonly hasNext: boolean;
    readonly limit: number;
  };
}

export function buildPage<T>(
  items: T[],
  limit: number,
  toCursor: (item: T) => CursorPayload,
): Page<T> {
  const hasNext = items.length > limit;
  const sliced = hasNext ? items.slice(0, limit) : items;
  const last = sliced[sliced.length - 1];
  return {
    data: sliced,
    pageInfo: {
      nextCursor: hasNext && last ? encodeCursor(toCursor(last)) : null,
      hasNext,
      limit,
    },
  };
}
