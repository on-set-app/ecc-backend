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
