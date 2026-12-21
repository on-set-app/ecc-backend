import { Injectable } from "@nestjs/common";
import type { UserConsent } from "@prisma/client";
import { z } from "zod";

import type { ConsentListResult, ConsentView, CursorQuery } from "@shared";

import { ValidationError } from "../../common/errors/app-error";
import { decodeCursor, encodeCursor } from "../../common/pagination/cursor";

import { ConsentRepository, type ConsentListKey } from "./consent.repository";

@Injectable()
export class ConsentService {
  constructor(private readonly repo: ConsentRepository) {}

  /** GET /v1/me/consents: the caller's own rows only, newest first. */
  async listMine(
    userId: string,
    query: CursorQuery,
  ): Promise<ConsentListResult> {
    const rows = await this.repo.listForUser(
      userId,
      query.limit,
      keyOf(query.cursor),
    );
    const page = rows.slice(0, query.limit);
    const last = page[page.length - 1];
    return {
      items: page.map(toConsentView),
      nextCursor:
        rows.length > query.limit && last
          ? encodeCursor({
              id: last.id,
              sortValue: last.acceptedAt.toISOString(),
            })
          : null,
    };
  }
}

export function toConsentView(row: UserConsent): ConsentView {
  return {
    id: row.id,
    kind: row.doc,
    version: row.version,
    locale: row.locale,
    acceptedAt: row.acceptedAt.toISOString(),
    context:
      row.contextType !== null && row.contextId !== null
        ? { type: row.contextType, id: row.contextId }
        : null,
  };
}

/**
 * The cursor's sortValue as this list writes it: an ISO UTC datetime with a
 * four-digit year (`new Date` also takes extended years Postgres cannot
 * compare, so the check is strict, as on the saved-talent list).
 */
const CursorTime = z.string().datetime();

function keyOf(cursor: string | undefined): ConsentListKey | undefined {
  const decoded = decodeCursor(cursor);
  if (!decoded) return undefined;
  const parsed = CursorTime.safeParse(decoded.sortValue);
  const acceptedAt = parsed.success ? new Date(parsed.data) : null;
  if (!acceptedAt || Number.isNaN(acceptedAt.getTime())) {
    throw new ValidationError("Invalid pagination cursor");
  }
  return { acceptedAt, id: decoded.id };
}
