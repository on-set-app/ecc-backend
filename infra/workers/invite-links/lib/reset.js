// https://on-set.app/reset-password — retired (UX phase B1, docs/ux-phase/B1-sign-in.md).
// "Forgot password" now emails a 6-digit code that is entered in the app, so this path only
// says so, with an Open the app button. It has no form, reads no token (a ?token=… from a link
// emailed before the change is ignored) and never calls the API. A POST from a form opened
// before the change gets the same page with 410; its body is not read.

import { COPY, pickLang } from "./copy.js";
import { RESET_STYLES, renderResetPage } from "./reset-page.js";

export const RESET_PAGE_PATHS = ["/reset-password", "/reset-password/"];
const ALLOW = "GET, HEAD, POST";
const NO_STORE = "no-store";

export async function resetPasswordPage(request, env, url) {
  const { method } = request;
  if (method !== "GET" && method !== "HEAD" && method !== "POST") {
    return new Response("Method not allowed", {
      status: 405,
      headers: { allow: ALLOW, "cache-control": NO_STORE },
    });
  }
  const lang = pickLang(url, request.headers.get("accept-language"));
  const html = renderResetPage({
    lang,
    switchHref: `?lang=${COPY[lang].switchLang}`,
  });
  return new Response(method === "HEAD" ? null : html, {
    status: method === "POST" ? 410 : 200,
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

/** default-src 'none', plus the page's one style by SHA-256. No script, no form. */
function contentSecurityPolicy() {
  cspPromise ??= sha256(RESET_STYLES).then((style) =>
    [
      "default-src 'none'",
      `style-src 'sha256-${style}'`,
      "base-uri 'none'",
      "form-action 'none'",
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
