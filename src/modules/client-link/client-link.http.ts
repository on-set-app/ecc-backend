import { randomBytes } from "node:crypto";

import type { Request, Response } from "express";

import { CLIENT_LINK_PIN_COOKIE_PREFIX } from "./client-link.constants";

// =============================================================================
// HTTP plumbing for /p (ON-SET 2, Decision 2) — pure helpers.
// -----------------------------------------------------------------------------
// Every response under /p carries BASELINE_HEADERS, set by middleware before
// any guard runs, so a 404, a 429 or a crash is covered too. An HTML render
// then replaces the CSP with one that names its nonce and media origins.
// =============================================================================

/** The strictest CSP: what every non-HTML or error response gets. */
export const BASELINE_CSP =
  "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

export const BASELINE_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy": BASELINE_CSP,
  "X-Robots-Tag": "noindex, nofollow",
  // The token is in the URL: no page or media request may forward it.
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
  Pragma: "no-cache",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Opener-Policy": "same-origin",
};

export function newNonce(): string {
  return randomBytes(16).toString("base64");
}

/**
 * The page CSP. Images may come only from the origins of the presigned URLs
 * this response actually contains; with none, 'none'. The page plays no
 * video or audio, so media-src is 'none'. Style and script only by nonce;
 * fetch only to self.
 */
export function buildPageCsp(
  nonce: string,
  mediaOrigins: readonly string[],
): string {
  const media = mediaOrigins.length > 0 ? mediaOrigins.join(" ") : "'none'";
  return [
    "default-src 'none'",
    `img-src ${media}`,
    "media-src 'none'",
    `style-src 'nonce-${nonce}'`,
    `script-src 'nonce-${nonce}'`,
    "connect-src 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join("; ");
}

export function applyBaselineHeaders(res: Response): void {
  for (const [name, value] of Object.entries(BASELINE_HEADERS)) {
    res.setHeader(name, value);
  }
}

/**
 * Where ClientLinkHttpMiddleware leaves the verified link id (or null) for
 * the throttle tracker: verified once per request, before any guard.
 */
export const CLIENT_LINK_REQ_LINK_ID = "clientLinkVerifiedId";

/**
 * Rate-limit key: caller IP + the VERIFIED link id. A token whose signature
 * does not check out keys as `ip:-`, so made-up tokens all share one bucket
 * per IP instead of each getting a fresh one.
 */
export function clientLinkTracker(req: Record<string, unknown>): string {
  const verified = req[CLIENT_LINK_REQ_LINK_ID];
  const id = typeof verified === "string" && verified ? verified : "-";
  return `${String(req.ip ?? "-")}:${id}`;
}

const TOKEN_IN_URL = /^\/p\/([^/?#]+)/;

/** The token segment of a /p URL (for code that runs before routing). */
export function tokenFromUrl(url: string | undefined): string | undefined {
  return url ? TOKEN_IN_URL.exec(url)?.[1] : undefined;
}

/** Whether a URL is on the public client page. */
export function isClientLinkUrl(url: string | undefined): boolean {
  return (
    !!url && (url === "/p" || url.startsWith("/p/") || url.startsWith("/p?"))
  );
}

export function pinCookieName(linkId: string): string {
  return `${CLIENT_LINK_PIN_COOKIE_PREFIX}${linkId}`;
}

const MAX_COOKIE_HEADER = 8192;

/** A minimal Cookie header parser (no cookie-parser dependency). */
export function parseCookies(header: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (!header || header.length > MAX_COOKIE_HEADER) return out;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    let value = part.slice(eq + 1).trim();
    if (value.startsWith('"') && value.endsWith('"'))
      value = value.slice(1, -1);
    try {
      value = decodeURIComponent(value);
    } catch {
      continue;
    }
    if (!out.has(name)) out.set(name, value);
  }
  return out;
}

const TOKEN_SHAPE = /^[A-Za-z0-9._-]{1,80}$/;

/** `/p/<token>` for links on a page; a malformed token becomes a placeholder. */
export function basePathFor(token: unknown): string {
  return typeof token === "string" && TOKEN_SHAPE.test(token)
    ? `/p/${token}`
    : "/p/-";
}

/** Whether the caller wants JSON back (the page script) rather than HTML. */
export function wantsJson(req: Request): boolean {
  const type = req.headers["content-type"] ?? "";
  const accept = req.headers.accept ?? "";
  return (
    type.includes("application/json") || accept.startsWith("application/json")
  );
}
