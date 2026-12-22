// on-set.app invite links (docs/referral/LINKS.md, docs/referral/CONTRACT.md §1 and §3)
// and the retired password reset link's page.
//   GET /i/:code                                 the invite page (Arabic first, ?lang=en)
//   GET|POST /reset-password                     static: reset in the app by code (lib/reset.js)
//   GET /.well-known/apple-app-site-association  iOS Universal Links for /i/*
//   GET /.well-known/assetlinks.json             Android App Links (domain-wide)
//   GET /                                        302 to HOME_URL when set (needs its own route)
// Everything else is 404. No analytics, no cookies, nothing stored.

import { lookupCode } from "./lib/api.js";
import { looksLikeCode, parseCode } from "./lib/code.js";
import { pickLang } from "./lib/copy.js";
import { renderPage } from "./lib/page.js";
import { RESET_PAGE_PATHS, resetPasswordPage } from "./lib/reset.js";
import { appleAppSiteAssociation, assetLinks } from "./lib/well-known.js";

const INVITE_PREFIX = "/i/";
const AASA_PATH = "/.well-known/apple-app-site-association";
const ASSETLINKS_PATH = "/.well-known/assetlinks.json";
const VALID_CACHE = "public, max-age=60";
const NO_STORE = "no-store";
const WELL_KNOWN_CACHE = "public, max-age=3600";

const STATUS_BY_STATE = {
  VALID: 200,
  NOT_FOUND: 404,
  USED_UP: 200,
  EXPIRED: 200,
  REVOKED: 200,
  PAUSED: 200,
  NEUTRAL: 200,
  ERROR: 502,
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    // The only path that answers a POST (a form opened before it was retired); it answers its
    // own 405s.
    if (RESET_PAGE_PATHS.includes(path)) {
      return resetPasswordPage(request, env, url);
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", {
        status: 405,
        headers: { allow: "GET, HEAD" },
      });
    }

    if (path === AASA_PATH) return json(request, appleAppSiteAssociation(env));
    if (path === ASSETLINKS_PATH) return json(request, assetLinks(env));
    if (path.startsWith(INVITE_PREFIX)) return invitePage(request, env, url);
    if (path === "/" && isHttpsUrl(env.HOME_URL)) {
      return new Response(null, {
        status: 302,
        headers: { location: env.HOME_URL, "cache-control": NO_STORE },
      });
    }
    return new Response("Not found", {
      status: 404,
      headers: { "cache-control": NO_STORE },
    });
  },
};

async function invitePage(request, env, url) {
  const code = parseCode(
    safeDecode(url.pathname.slice(INVITE_PREFIX.length).replace(/\/+$/, "")),
  );
  let result = code
    ? await lookupCode(code, request, env)
    : { state: "NOT_FOUND" };
  // The neutral page shows the code as typed; only a format that can exist.
  if (result.state === "NEUTRAL" && !looksLikeCode(code)) {
    result = { state: "NOT_FOUND" };
  }
  const lang = pickLang(url, request.headers.get("accept-language"));
  const nonce = crypto.randomUUID().replace(/-/g, "");
  const html = renderPage({
    lang,
    nonce,
    result,
    code,
    stores: {
      appStore: isHttpsUrl(env.APP_STORE_URL) ? env.APP_STORE_URL : "",
      playStore: isHttpsUrl(env.PLAY_STORE_URL) ? env.PLAY_STORE_URL : "",
    },
  });
  const headers = {
    "content-type": "text/html; charset=utf-8",
    "cache-control": result.state === "VALID" ? VALID_CACHE : NO_STORE,
    vary: "Accept-Language",
    "content-language": lang,
    "content-security-policy": [
      "default-src 'none'",
      "img-src https:",
      `style-src 'nonce-${nonce}'`,
      `script-src 'nonce-${nonce}'`,
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join("; "),
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "x-robots-tag": "noindex, nofollow",
  };
  const status = STATUS_BY_STATE[result.state] ?? 502;
  return new Response(request.method === "HEAD" ? null : html, {
    status,
    headers,
  });
}

function json(request, body) {
  return new Response(request.method === "HEAD" ? null : JSON.stringify(body), {
    status: 200,
    headers: {
      "content-type": "application/json",
      "cache-control": WELL_KNOWN_CACHE,
      "x-content-type-options": "nosniff",
    },
  });
}

function safeDecode(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return "";
  }
}

function isHttpsUrl(value) {
  if (typeof value !== "string" || !value) return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}
