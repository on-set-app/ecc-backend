// https://on-set.app/reset-password?token=… — the web fallback for the "Forgot password" email
// (docs/referral/LINKS.md). With the app installed and the domain verified, iOS and Android
// open the app's "Set a new password" screen and this page is never shown.
//   GET  ?token=…  Open in the app (reset-page.js appResetLink) and a form. It never calls
//                  the API, so mail scanners and link previews cannot use the link up.
//   POST           form-encoded token, password, confirm. Checked here first (same twice, 8
//                  to 128 characters), then POST /v1/auth/password/reset from the Worker.
// The form is offered only when the API can see the visitor's IP (PROXY_SECRET and the Cloud
// Run API_ORIGIN, api.js canForwardClientIp). Otherwise every web reset would share one
// per-IP bucket and junk posts could shut the form for everyone, so the page offers only
// Open in the app and calls nothing, the way the invite page goes neutral.
// The token is checked for shape only. Nothing is stored or logged: the token is a credential
// until it is used or its 60 minutes pass, and the password is never written back out.

import {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  canForwardClientIp,
  resetPassword,
} from "./api.js";
import { COPY, pickLang } from "./copy.js";
import { RESET_SCRIPT, RESET_STYLES, renderResetPage } from "./reset-page.js";

export const RESET_PAGE_PATHS = ["/reset-password", "/reset-password/"];
// Opaque and URL-safe: RFC 3986 unreserved characters, bounded so junk never reaches the API.
const TOKEN_PATTERN = /^[A-Za-z0-9._~-]{16,256}$/;
const MAX_FORM_BYTES = 8 * 1024;
const FORM_TYPE = "application/x-www-form-urlencoded";
const ALLOW = "GET, HEAD, POST";
const NO_STORE = "no-store";
// ecc-mobile app.json android.package; ANDROID_PACKAGE in wrangler.jsonc overrides it.
const DEFAULT_ANDROID_PACKAGE = "app.onset";
const ANDROID_PACKAGE_PATTERN =
  /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;

// API outcome -> [status, view]. A refused password, a 429 and a failure keep the form (and
// the token) so the person can try again; a used, expired or locked-account link cannot be
// retried and carries no token.
const RESULT_BY_OUTCOME = {
  DONE: [200, { state: "DONE" }],
  TOKEN_INVALID: [400, { state: "TOKEN_INVALID" }],
  TOKEN_EXPIRED: [400, { state: "TOKEN_EXPIRED" }],
  ACCOUNT_LOCKED: [403, { state: "ACCOUNT_LOCKED" }],
  WEAK_PASSWORD: [400, { state: "FORM", error: "weak" }],
  RATE_LIMITED: [429, { state: "FORM", error: "rateLimited" }],
  UNAVAILABLE: [503, { state: "APP_ONLY" }],
  ERROR: [502, { state: "FORM", error: "failed" }],
};
const VIEWS_WITH_TOKEN = ["FORM", "APP_ONLY"];

/** The token when it has the shape of one, else null. */
export function parseResetToken(raw) {
  return typeof raw === "string" && TOKEN_PATTERN.test(raw) ? raw : null;
}

/** "tooShort" | "tooLong" | "mismatch" | null. Counts characters, not UTF-16 units or bytes. */
export function checkNewPassword(password, confirm) {
  const length = Array.from(password).length;
  if (length < MIN_PASSWORD_LENGTH) return "tooShort";
  if (length > MAX_PASSWORD_LENGTH) return "tooLong";
  if (password !== confirm) return "mismatch";
  return null;
}

export async function resetPasswordPage(request, env, url) {
  const { method } = request;
  if (method !== "GET" && method !== "HEAD" && method !== "POST") {
    return new Response("Method not allowed", {
      status: 405,
      headers: { allow: ALLOW, "cache-control": NO_STORE },
    });
  }
  const lang = pickLang(url, request.headers.get("accept-language"));
  const ctx = {
    request,
    lang,
    androidPackage: androidPackageFor(request, env),
  };
  const other = COPY[lang].switchLang;
  const usable = canForwardClientIp(request, env);

  if (method !== "POST") {
    const token = parseResetToken(url.searchParams.get("token"));
    if (!token) return page(ctx, 400, { state: "INVALID" }, `?lang=${other}`);
    const switchHref = `?token=${encodeURIComponent(token)}&lang=${other}`;
    const state = usable ? "FORM" : "APP_ONLY";
    return page(ctx, 200, { state, token }, switchHref);
  }

  // Result pages have no language link: it would have to carry the token in a GET again.
  const form = await readForm(request);
  const token = parseResetToken(form?.get("token"));
  if (!token) return page(ctx, 400, { state: "INVALID" });
  if (!usable) return page(ctx, 503, { state: "APP_ONLY", token });
  const password = form.get("password") ?? "";
  const problem = checkNewPassword(password, form.get("confirm") ?? "");
  if (problem) {
    return page(ctx, 400, { state: "FORM", token, error: problem });
  }
  const outcome = await resetPassword(token, password, request, env);
  const [status, view] = RESULT_BY_OUTCOME[outcome] ?? RESULT_BY_OUTCOME.ERROR;
  const withToken = VIEWS_WITH_TOKEN.includes(view.state);
  return page(ctx, status, withToken ? { ...view, token } : view);
}

/** The package an Android visitor's intent: link is pinned to; null for everyone else. */
function androidPackageFor(request, env) {
  if (!(request.headers.get("user-agent") ?? "").includes("Android")) {
    return null;
  }
  const configured = (env.ANDROID_PACKAGE ?? "").trim();
  return ANDROID_PACKAGE_PATTERN.test(configured)
    ? configured
    : DEFAULT_ANDROID_PACKAGE;
}

async function page(
  { request, lang, androidPackage },
  status,
  view,
  switchHref = null,
) {
  const html = renderResetPage({ lang, view, switchHref, androidPackage });
  return new Response(request.method === "HEAD" ? null : html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": NO_STORE,
      "content-language": lang,
      "content-security-policy": await contentSecurityPolicy(),
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "x-robots-tag": "noindex, nofollow",
    },
  });
}

let cspPromise;

/** default-src 'none', plus the page's one style and one script by SHA-256. */
function contentSecurityPolicy() {
  cspPromise ??= Promise.all([sha256(RESET_STYLES), sha256(RESET_SCRIPT)]).then(
    ([style, script]) =>
      [
        "default-src 'none'",
        `style-src 'sha256-${style}'`,
        `script-src 'sha256-${script}'`,
        "base-uri 'none'",
        "form-action 'self'",
        "frame-ancestors 'none'",
      ].join("; "),
  );
  return cspPromise;
}

async function sha256(text) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

/** The form fields, or null for another content type or a body over MAX_FORM_BYTES. */
async function readForm(request) {
  const type = (request.headers.get("content-type") ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  if (type !== FORM_TYPE) return null;
  if (Number(request.headers.get("content-length")) > MAX_FORM_BYTES) {
    return null;
  }
  try {
    const text = await readBounded(request.body, MAX_FORM_BYTES);
    return text === null ? null : new URLSearchParams(text);
  } catch {
    return null;
  }
}

async function readBounded(stream, maxBytes) {
  if (!stream) return "";
  const reader = stream.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}
