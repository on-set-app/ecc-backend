// GET <API_ORIGIN>/v1/referrals/:code (docs/referral/CONTRACT.md §3), reduced to one of:
//   { state: "VALID", code, displayCode, inviterFirstName, inviterPhotoUrl, partnerName }
//   { state: "NOT_FOUND" | "USED_UP" | "EXPIRED" | "REVOKED" }
//   { state: "PAUSED", pausedMessage: { en, ar } | null }
//   { state: "RATE_LIMITED" }   the API answered 429
//   { state: "ERROR" }          anything else: network, timeout, 5xx, unexpected body
//
// Client IP: the API rate-limits invalid lookups per IP (10 an hour). It trusts the caller's
// address only from x-onset-client-ip sent together with x-onset-proxy-secret, the pattern of
// infra/workers/api-proxy and src/common/middleware/client-ip.middleware.ts. So when this
// Worker has the PROXY_SECRET secret it sends both; without it, every visitor shares this
// Worker's address in the API's eyes. The api-proxy drops incoming copies of both headers,
// so this only takes effect when API_ORIGIN is the Cloud Run URL (docs/referral/LINKS.md).

import { displayCode as toDisplayCode } from "./code.js";

export const CLIENT_IP_HEADER = "x-onset-client-ip";
export const PROXY_SECRET_HEADER = "x-onset-proxy-secret";
export const DEFAULT_API_ORIGIN = "https://api.on-set.app";
const TIMEOUT_MS = 4000;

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
  let response;
  try {
    const target = `${apiOrigin(env)}/v1/referrals/${encodeURIComponent(code)}`;
    const headers = { accept: "application/json" };
    const clientIp = request.headers.get("cf-connecting-ip");
    if (env.PROXY_SECRET && clientIp) {
      headers[CLIENT_IP_HEADER] = clientIp;
      headers[PROXY_SECRET_HEADER] = env.PROXY_SECRET;
    }
    response = await fetchImpl(target, {
      method: "GET",
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return { state: "ERROR" };
  }
  if (response.status === 429) return { state: "RATE_LIMITED" };
  if (response.status !== 200) return { state: "ERROR" };
  let body;
  try {
    body = await response.json();
  } catch {
    return { state: "ERROR" };
  }
  return interpret(body, code);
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
