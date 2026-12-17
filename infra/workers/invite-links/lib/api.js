// GET <API_ORIGIN>/v1/referrals/:code (docs/referral/CONTRACT.md §3), reduced to one of:
//   { state: "VALID", code, displayCode, inviterFirstName, inviterPhotoUrl, partnerName }
//   { state: "NOT_FOUND" | "USED_UP" | "EXPIRED" | "REVOKED" }
//   { state: "PAUSED", pausedMessage: { en, ar } | null }
//   { state: "NEUTRAL" }   no lookup (see below), or the API answered 429
//   { state: "ERROR" }     anything else: bad API_ORIGIN, network, timeout, 5xx, unexpected body
//
// Client IP: the API rate-limits invalid lookups per IP (10 an hour). It trusts the caller's
// address only from x-onset-client-ip sent together with x-onset-proxy-secret, the pattern of
// infra/workers/api-proxy and src/common/middleware/client-ip.middleware.ts. The api-proxy at
// api.on-set.app drops incoming copies of both headers, so the IP gets through only with the
// PROXY_SECRET secret AND API_ORIGIN set to the Cloud Run URL (docs/referral/LINKS.md).
// Otherwise every visitor would share this Worker's address, and ten bad links would lock
// every invite page for an hour: so then there is no lookup at all, and the page is the
// neutral one (the code, Copy, Open in the app). A 429 also gets the neutral page.
//
// POST <API_ORIGIN>/v1/auth/password/reset { token, password } (resetPassword below), for the
// /reset-password page, reduced to one of RESET_OUTCOMES. Same rule as the lookup: only with
// the visitor's IP (canForwardClientIp). Without it every web reset would count against this
// Worker's one address, and a few dozen junk posts an hour would shut the form for everyone;
// so then nothing is sent (UNAVAILABLE) and the page offers only Open in the app. The token
// and password go in the JSON body only and are never logged.

import { displayCode as toDisplayCode } from "./code.js";

export const CLIENT_IP_HEADER = "x-onset-client-ip";
export const PROXY_SECRET_HEADER = "x-onset-proxy-secret";
export const DEFAULT_API_ORIGIN = "https://api.on-set.app";
/** The public API host, behind the api-proxy: client-IP headers never get through it. */
export const PUBLIC_API_HOST = "api.on-set.app";
const TIMEOUT_MS = 4000;
// Hashing a password takes the API a moment; a timeout after it has saved the password would
// show "try again" for a link that is now used, so wait longer than the lookup does.
const RESET_TIMEOUT_MS = 10000;
export const RESET_PATH = "/v1/auth/password/reset";
/** The API answers WEAK_PASSWORD below this; the page checks it first and calls nothing. */
export const MIN_PASSWORD_LENGTH = 8;
/** The API's limit, in characters (not bytes); also checked first, without a call. */
export const MAX_PASSWORD_LENGTH = 128;

/** What a reset attempt came to; anything unexpected is ERROR. */
export const RESET_OUTCOMES = [
  "DONE",
  "TOKEN_INVALID",
  "TOKEN_EXPIRED",
  "WEAK_PASSWORD",
  "ACCOUNT_LOCKED",
  "RATE_LIMITED",
  "UNAVAILABLE", // not sent: the visitor's IP cannot reach the API
  "ERROR",
];
// Error body codes of POST /v1/auth/password/reset, by status.
const RESET_OUTCOME_BY_CODE = {
  400: {
    RESET_TOKEN_INVALID: "TOKEN_INVALID", // unknown or already used
    RESET_TOKEN_EXPIRED: "TOKEN_EXPIRED", // past its 60 minutes
    WEAK_PASSWORD: "WEAK_PASSWORD",
  },
  403: {
    ACCOUNT_LOCKED: "ACCOUNT_LOCKED", // the link is used up all the same
  },
};

export const INVALID_REASONS = [
  "NOT_FOUND",
  "USED_UP",
  "EXPIRED",
  "REVOKED",
  "PAUSED",
];
const CODE_PATTERN = /^[A-Z0-9]{1,40}$/;
const DISPLAY_PATTERN = /^ONSET-[A-Z0-9]{1,40}$/;

export function apiOrigin(env) {
  const origin = (env.API_ORIGIN || DEFAULT_API_ORIGIN).trim();
  const url = new URL(origin); // throws on a malformed var: caught by the caller as ERROR
  if (url.protocol !== "https:") throw new Error("API_ORIGIN must be https");
  return url.origin;
}

export async function lookupCode(code, request, env, fetchImpl = fetch) {
  let origin;
  try {
    origin = apiOrigin(env);
  } catch {
    return { state: "ERROR" };
  }
  const forwarded = clientIpHeaders(origin, request, env);
  if (!forwarded) return { state: "NEUTRAL" };
  let response;
  try {
    const target = `${origin}/v1/referrals/${encodeURIComponent(code)}`;
    const headers = { accept: "application/json", ...forwarded };
    response = await fetchImpl(target, {
      method: "GET",
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return { state: "ERROR" };
  }
  // Rate-limited (this visitor, or a shared address): say nothing about the code.
  if (response.status === 429) return { state: "NEUTRAL" };
  if (response.status !== 200) return { state: "ERROR" };
  let body;
  try {
    body = await response.json();
  } catch {
    return { state: "ERROR" };
  }
  return interpret(body, code);
}

/**
 * The visitor's IP and the shared secret, or null when they cannot reach the API's rate limit:
 * no PROXY_SECRET, no visitor IP, or the public host (whose proxy drops both headers).
 */
function clientIpHeaders(origin, request, env) {
  const clientIp = request.headers.get("cf-connecting-ip");
  if (
    !env.PROXY_SECRET ||
    !clientIp ||
    new URL(origin).hostname === PUBLIC_API_HOST
  ) {
    return null;
  }
  return {
    [CLIENT_IP_HEADER]: clientIp,
    [PROXY_SECRET_HEADER]: env.PROXY_SECRET,
  };
}

/** True when the API can be called with the visitor's IP (see clientIpHeaders). */
export function canForwardClientIp(request, env) {
  try {
    return clientIpHeaders(apiOrigin(env), request, env) !== null;
  } catch {
    return false;
  }
}

/**
 * Sets the new password for a reset token. Resolves to one of RESET_OUTCOMES; never throws.
 * Success is any 2xx (the API answers 200 with a TokenPair, which is not read: the page
 * signs nobody in). Without the visitor's IP nothing is sent: UNAVAILABLE.
 */
export async function resetPassword(
  token,
  password,
  request,
  env,
  fetchImpl = fetch,
) {
  let origin;
  try {
    origin = apiOrigin(env);
  } catch {
    return "ERROR";
  }
  const forwarded = clientIpHeaders(origin, request, env);
  if (!forwarded) return "UNAVAILABLE";
  let response;
  try {
    response = await fetchImpl(`${origin}${RESET_PATH}`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        ...forwarded,
      },
      body: JSON.stringify({ token, password }),
      redirect: "manual",
      signal: AbortSignal.timeout(RESET_TIMEOUT_MS),
    });
  } catch {
    return "ERROR";
  }
  const codes = RESET_OUTCOME_BY_CODE[response.status];
  if (!codes) {
    await discard(response);
    if (response.status >= 200 && response.status < 300) return "DONE";
    return response.status === 429 ? "RATE_LIMITED" : "ERROR";
  }
  let body;
  try {
    body = await response.json();
  } catch {
    return "ERROR";
  }
  const code = body && typeof body === "object" ? body.code : undefined;
  return Object.hasOwn(codes, code) ? codes[code] : "ERROR";
}

async function discard(response) {
  try {
    await response.body?.cancel();
  } catch {
    // Nothing to free.
  }
}

export function interpret(body, requestedCode) {
  if (!body || typeof body !== "object") return { state: "ERROR" };
  if (body.valid === true) {
    const code = CODE_PATTERN.test(body.code) ? body.code : requestedCode;
    return {
      state: "VALID",
      code,
      displayCode: DISPLAY_PATTERN.test(body.displayCode)
        ? body.displayCode
        : toDisplayCode(code),
      inviterFirstName: text(body.inviterFirstName),
      inviterPhotoUrl: httpsUrl(body.inviterPhotoUrl),
      partnerName: text(body.partnerName),
    };
  }
  if (body.valid === false && INVALID_REASONS.includes(body.reason)) {
    if (body.reason !== "PAUSED") return { state: body.reason };
    return {
      state: "PAUSED",
      pausedMessage: pausedMessage(body.pausedMessage),
    };
  }
  return { state: "ERROR" };
}

function text(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().slice(0, 80);
  return trimmed || null;
}

function httpsUrl(value) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

function pausedMessage(value) {
  if (!value || typeof value !== "object") return null;
  const en = typeof value.en === "string" ? value.en.trim().slice(0, 500) : "";
  const ar = typeof value.ar === "string" ? value.ar.trim().slice(0, 500) : "";
  return en || ar ? { en, ar } : null;
}
