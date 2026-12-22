import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";

import worker from "../index.js";

// UX phase B1: /reset-password is a static page that sends people to the code reset in the
// app. No form, no token handling, no API call.

const ENV = {
  API_ORIGIN: "https://api.example.test",
  PROXY_SECRET: "s".repeat(64),
  APPLE_TEAM_ID: "TEAM123456",
  IOS_BUNDLE_ID: "app.on-set",
  ANDROID_PACKAGE: "app.onset",
  ANDROID_CERT_SHA256: "",
  APP_STORE_URL: "",
  PLAY_STORE_URL: "",
  HOME_URL: "",
};
const TOKEN = "Zx9_k-Qw3.eRt~yU1iOp2aSd4fGh5jKl";
const ANDROID_UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126 Mobile";

let realFetch;
let calls;

beforeEach(() => {
  realFetch = globalThis.fetch;
  calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return Response.json({});
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

function get(path, { headers = {}, method = "GET", body } = {}) {
  return worker.fetch(
    new Request(`https://on-set.app${path}`, {
      method,
      headers: { "cf-connecting-ip": "203.0.113.7", ...headers },
      body,
    }),
    ENV,
  );
}

function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("base64");
}

function assertPageHeaders(res) {
  assert.match(res.headers.get("content-type"), /^text\/html; charset=utf-8/);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("referrer-policy"), "no-referrer");
  assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(res.headers.get("x-frame-options"), "DENY");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("set-cookie"), null);
  const csp = res.headers.get("content-security-policy");
  for (const directive of [
    "default-src 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ]) {
    assert.ok(csp.includes(directive), `CSP has ${directive}`);
  }
  assert.doesNotMatch(csp, /script-src|unsafe-inline|unsafe-eval|nonce-/);
}

/** Only Open in the app: no form, no script, no token. */
function assertStatic(html) {
  assert.doesNotMatch(html, /<form|<input|<script/);
  assert.ok(!html.includes(TOKEN), "the token is not in the page");
  assert.match(html, /<a class="button primary" href="onset:\/\/">/);
  assert.doesNotMatch(html, /intent:|auth\/reset-password/);
}

describe("GET /reset-password (retired)", () => {
  it("says, in Arabic by default, that the reset is done in the app with a code", async () => {
    const res = await get(`/reset-password?token=${TOKEN}`);
    assert.equal(res.status, 200);
    assertPageHeaders(res);
    assert.equal(res.headers.get("content-language"), "ar");
    const html = await res.text();
    assert.match(html, /<html lang="ar" dir="rtl">/);
    assert.match(html, /<h1>غيّر الباسورد من التطبيق<\/h1>/);
    assert.match(html, /كود من 6 أرقام/);
    assert.match(html, />افتح في التطبيق</);
    assert.match(html, /href="\?lang=en"/);
    assertStatic(html);
    assert.equal(calls.length, 0);
  });

  it("is in English with ?lang=en or an English Accept-Language", async () => {
    const html = await (
      await get(`/reset-password?token=${TOKEN}&lang=en`)
    ).text();
    assert.match(html, /<html lang="en" dir="ltr">/);
    assert.match(html, /<h1>Reset your password in the app<\/h1>/);
    assert.match(html, /6-digit code/);
    assert.match(html, />Open in the app</);
    assert.match(html, /href="\?lang=ar"/);
    assertStatic(html);
    const byHeader = await get("/reset-password", {
      headers: { "accept-language": "en-GB,en;q=0.9" },
    });
    assert.equal(byHeader.headers.get("content-language"), "en");
  });

  it("is the same page with no token, any token, a trailing slash and on Android", async () => {
    for (const [path, headers] of [
      ["/reset-password", {}],
      [
        `/reset-password?token=${encodeURIComponent('"><script>x</script>')}`,
        {},
      ],
      [`/reset-password/?token=${TOKEN}`, {}],
      [`/reset-password?token=${TOKEN}`, { "user-agent": ANDROID_UA }],
    ]) {
      const res = await get(path, { headers });
      assert.equal(res.status, 200, path);
      assertStatic(await res.text());
    }
    assert.equal(calls.length, 0);
  });

  it("allows exactly the inline style by hash", async () => {
    const res = await get("/reset-password?lang=en");
    const csp = res.headers.get("content-security-policy");
    const html = await res.text();
    const style = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1];
    assert.ok(style);
    assert.ok(csp.includes(`style-src 'sha256-${sha256(style)}'`), csp);
    assert.doesNotMatch(html, /<script|<link|<img|@import|url\(/);
  });

  it("answers HEAD without a body", async () => {
    const res = await get(`/reset-password?token=${TOKEN}`, {
      method: "HEAD",
    });
    assert.equal(res.status, 200);
    assertPageHeaders(res);
    assert.equal(await res.text(), "");
  });
});

describe("/reset-password (retired) — other requests", () => {
  it("answers a POST from an old form with the page and 410, and calls nothing", async () => {
    const res = await get("/reset-password?lang=en", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        token: TOKEN,
        password: "S3cret password",
        confirm: "S3cret password",
      }).toString(),
    });
    assert.equal(res.status, 410);
    assertPageHeaders(res);
    const html = await res.text();
    assertStatic(html);
    assert.ok(!html.includes("S3cret"), "the password is not in the page");
    assert.equal(calls.length, 0);
  });

  it("refuses other methods", async () => {
    const res = await get("/reset-password", { method: "PUT" });
    assert.equal(res.status, 405);
    assert.equal(res.headers.get("allow"), "GET, HEAD, POST");
  });

  it("leaves POST refused everywhere else", async () => {
    const res = await get("/i/7KQ4M2XA", { method: "POST" });
    assert.equal(res.status, 405);
    assert.equal(res.headers.get("allow"), "GET, HEAD");
  });

  it("404s other paths the route catches", async () => {
    assert.equal((await get(`/reset-passwords?token=${TOKEN}`)).status, 404);
    assert.equal((await get(`/reset-password/x?token=${TOKEN}`)).status, 404);
  });

  it("logs nothing", async () => {
    const original = { ...console };
    const logged = [];
    for (const level of ["log", "info", "warn", "error", "debug"]) {
      console[level] = (...args) => logged.push(args);
    }
    try {
      await get(`/reset-password?token=${TOKEN}`);
      await get("/reset-password", { method: "POST", body: "token=x" });
    } finally {
      Object.assign(console, original);
    }
    assert.deepEqual(logged, []);
  });
});
