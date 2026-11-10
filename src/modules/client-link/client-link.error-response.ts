import { HttpException } from "@nestjs/common";
import { ErrorCodes } from "@shared";
import type { Request, Response } from "express";

import { AppError } from "../../common/errors/app-error";

import {
  applyBaselineHeaders,
  basePathFor,
  buildPageCsp,
  newNonce,
  tokenFromUrl,
  wantsJson,
} from "./client-link.http";
import { renderMessagePage, type MessageKind } from "./client-link.page";
import { resolvePageLang } from "./client-link.page-copy";

// =============================================================================
// One way to answer a failed /p request (ON-SET 2, R-19): used by the page
// exception filter, the /p request limits, the per-IP limit and the global
// filter for body-parser errors on /p.
// =============================================================================

const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const HTTP_TOO_MANY = 429;
const HTTP_INTERNAL = 500;

export function clientLinkErrorStatus(exception: unknown): number {
  if (exception instanceof AppError) return exception.status;
  if (exception instanceof HttpException) return exception.getStatus();
  // body-parser / http-errors (413 too large, 400 bad JSON, 415 charset).
  if (typeof exception === "object" && exception !== null) {
    const status = (exception as { status?: unknown }).status;
    if (typeof status === "number" && status >= 400 && status < 500) {
      return status;
    }
  }
  return HTTP_INTERNAL;
}

function kindFor(status: number, code: string | null): MessageKind {
  if (code === ErrorCodes.CLIENT_LINK_PICKS_FULL) return "picksFull";
  if (status === HTTP_NOT_FOUND) return "notFound";
  if (status === HTTP_TOO_MANY) return "rateLimited";
  if (status >= HTTP_BAD_REQUEST && status < HTTP_INTERNAL) return "badPicks";
  return "error";
}

const CODE_BY_KIND: Readonly<Record<MessageKind, string>> = {
  notFound: ErrorCodes.NOT_FOUND,
  rateLimited: ErrorCodes.RATE_LIMITED,
  badPicks: ErrorCodes.VALIDATION_FAILED,
  picksFull: ErrorCodes.CLIENT_LINK_PICKS_FULL,
  error: ErrorCodes.INTERNAL_ERROR,
};

/**
 * Answer a failed /p request the way the client page answers: a state page
 * for a browser, `{ code }` for the page script. Used by the exception
 * filter, the /p body parsers and the per-IP limit, so no /p failure ever
 * falls through to the API's error envelope. Never echoes the exception's
 * detail, ids or the producer.
 */
export function sendClientLinkError(
  req: Request,
  res: Response,
  status: number,
  code: string | null = null,
): void {
  if (res.headersSent) return;
  const kind = kindFor(status, code);
  applyBaselineHeaders(res);
  if (wantsJson(req)) {
    res.status(status).json({ code: CODE_BY_KIND[kind] });
    return;
  }
  const nonce = newNonce();
  const lang = resolvePageLang(req.query?.lang, req.headers["accept-language"]);
  const token = req.params?.token ?? tokenFromUrl(req.originalUrl ?? req.url);
  const html = renderMessagePage(
    { lang, nonce, basePath: basePathFor(token) },
    kind,
  );
  res
    .status(status)
    .setHeader("Content-Security-Policy", buildPageCsp(nonce, []))
    .type("html")
    .send(html);
}
