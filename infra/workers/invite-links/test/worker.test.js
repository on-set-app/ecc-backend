import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";

import worker from "../index.js";
import { CLIENT_IP_HEADER, PROXY_SECRET_HEADER } from "../lib/api.js";
import { escapeHtml } from "../lib/page.js";

// The lookup is on: a secret, and an API origin that is not the public api.on-set.app host.
const SECRET = "s".repeat(64);
const VISITOR_IP = "203.0.113.7";
const ENV = {
  API_ORIGIN: "https://api.example.test",
  PROXY_SECRET: SECRET,
  APPLE_TEAM_ID: "TEAM123456",
  IOS_BUNDLE_ID: "app.on-set",
  ANDROID_PACKAGE: "app.onset",
  ANDROID_CERT_SHA256: "",
  APP_STORE_URL: "",
  PLAY_STORE_URL: "",
  HOME_URL: "",
};

const VALID = {
  valid: true,
  code: "7KQ4M2XA",
  displayCode: "ONSET-7KQ4M2XA",
  kind: "PERSONAL",
  inviterFirstName: "Mona",
  inviterPhotoUrl: "https://media.on-set.app/p/mona.jpg",
  partnerName: null,
};

let realFetch;
let calls;
let nextResponse;

beforeEach(() => {
  realFetch = globalThis.fetch;
  calls = [];
  nextResponse = () => Response.json(VALID);
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return nextResponse();
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

function get(path, { headers = {}, env = ENV, method = "GET" } = {}) {
  return worker.fetch(
    new Request(`https://on-set.app${path}`, {
      method,
      headers: { "cf-connecting-ip": VISITOR_IP, ...headers },
    }),
    env,
  );
}

/** The neutral page: the code, Copy, Open in the app, stores; nothing about the invite. */
function assertNeutral(html, display = "ONSET-7KQ4M2XA") {
  assert.match(html, new RegExp(`>${display}<`));
  assert.match(html, /<button id="copy"/);
  assert.match(html, /href="onset:\/\/i\/7KQ4M2XA"/);
  assert.match(html, /<script nonce=/);
  assert.doesNotMatch(html, /<img|<bdi>|invited you|Mona/);
  assert.doesNotMatch(
    html,
    /used up|expired|no longer works|paused|couldn&#39;t (find|check)|Too many/i,
  );
}

function apiAnswers(body, status = 200) {
  nextResponse = () => Response.json(body, { status });
}

describe("GET /i/:code — valid", () => {
  it("normalises the code before calling the API", async () => {
    await get("/i/onset-7kq4%20m2xa");
    assert.equal(calls.length, 1);
    assert.equal(
      calls[0].url,
      "https://api.example.test/v1/referrals/7KQ4M2XA",
    );
  });

  it("renders the Arabic page by default with a short cache", async () => {
    const res = await get("/i/7KQ4M2XA");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "public, max-age=60");
    assert.match(res.headers.get("content-type"), /^text\/html/);
    assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow");
    const html = await res.text();
    assert.match(html, /<html lang="ar" dir="rtl">/);
    assert.match(html, /<h1>وصلتك دعوة من <bdi>Mona<\/bdi> لـ ON-SET<\/h1>/);
    assert.match(
      html,
      /<meta property="og:title" content="وصلتك دعوة من Mona لـ ON-SET">/,
    );
    assert.match(html, />ONSET-7KQ4M2XA</);
    assert.match(html, /href="onset:\/\/i\/7KQ4M2XA"/);
    assert.match(html, /src="https:\/\/media\.on-set\.app\/p\/mona\.jpg"/);
    assert.match(html, /href="\?lang=en"/);
  });

  it("switches to English with ?lang=en", async () => {
    const html = await (await get("/i/7KQ4M2XA?lang=en")).text();
    assert.match(html, /<html lang="en" dir="ltr">/);
    assert.match(html, /<bdi>Mona<\/bdi> invited you to ON-SET/);
    assert.match(html, /Open in the app/);
    assert.match(html, /href="\?lang=ar"/);
  });

  it("follows Accept-Language when there is no ?lang", async () => {
    const en = await get("/i/7KQ4M2XA", {
      headers: { "accept-language": "en-US,en;q=0.9,ar;q=0.5" },
    });
    assert.equal(en.headers.get("content-language"), "en");
    const ar = await get("/i/7KQ4M2XA", {
      headers: { "accept-language": "en;q=0.4,ar-EG" },
    });
    assert.equal(ar.headers.get("content-language"), "ar");
    const other = await get("/i/7KQ4M2XA", {
      headers: { "accept-language": "fr-FR" },
    });
    assert.equal(other.headers.get("content-language"), "ar");
    const forced = await get("/i/7KQ4M2XA?lang=ar", {
      headers: { "accept-language": "en" },
    });
    assert.equal(forced.headers.get("content-language"), "ar");
  });

  it("shows the partner name for a campaign code", async () => {
    apiAnswers({
      ...VALID,
      kind: "CAMPAIGN",
      inviterFirstName: null,
      inviterPhotoUrl: null,
      partnerName: "AUC Theatre",
    });
    const html = await (await get("/i/AUC-THEATRE?lang=en")).text();
    assert.match(html, /An invite from <bdi>AUC Theatre<\/bdi>/);
    assert.doesNotMatch(html, /<img/);
  });

  it("falls back to a generic heading with no inviter or partner", async () => {
    apiAnswers({
      ...VALID,
      kind: "CAMPAIGN",
      inviterFirstName: null,
      inviterPhotoUrl: null,
      partnerName: null,
    });
    const html = await (await get("/i/AUCTHEATRE?lang=en")).text();
    assert.match(html, /You&#39;re invited to ON-SET/);
  });

  it("hides store buttons without URLs and shows them with https URLs", async () => {
    const without = await (await get("/i/7KQ4M2XA?lang=en")).text();
    assert.doesNotMatch(without, /App Store|Google Play/);
    const env = {
      ...ENV,
      APP_STORE_URL: "https://apps.apple.com/app/id1",
      PLAY_STORE_URL: "javascript:alert(1)",
    };
    const withUrls = await (await get("/i/7KQ4M2XA?lang=en", { env })).text();
    assert.match(
      withUrls,
      /href="https:\/\/apps\.apple\.com\/app\/id1"[^>]*>Download on the App Store/,
    );
    assert.doesNotMatch(withUrls, /Google Play|javascript:/);
  });

  it("sends a CSP whose nonce matches the inline style and script", async () => {
    const res = await get("/i/7KQ4M2XA");
    const csp = res.headers.get("content-security-policy");
    const nonce = /script-src 'nonce-([a-f0-9]+)'/.exec(csp)[1];
    assert.match(csp, /default-src 'none'/);
    const html = await res.text();
    assert.match(html, new RegExp(`<style nonce="${nonce}">`));
    assert.match(html, new RegExp(`<script nonce="${nonce}">`));
    assert.doesNotMatch(html, /<script[^>]+src=|<link[^>]+stylesheet/);
  });

  it("keeps the copy button hidden until the script runs", async () => {
    const html = await (await get("/i/7KQ4M2XA")).text();
    assert.match(html, /<button id="copy"[^>]* hidden /);
  });

  it("drops a non-https photo URL", async () => {
    apiAnswers({ ...VALID, inviterPhotoUrl: "http://evil.test/x.jpg" });
    const html = await (await get("/i/7KQ4M2XA")).text();
    assert.doesNotMatch(html, /<img/);
  });
});

describe("GET /i/:code — HTML escaping", () => {
  it("escapes inviter, partner, photo URL and display values", async () => {
    apiAnswers({
      ...VALID,
      inviterFirstName: `<script>alert("x")</script>`,
      inviterPhotoUrl: `https://media.on-set.app/a.jpg?"onerror="alert(1)`,
    });
    const html = await (await get("/i/7KQ4M2XA?lang=en")).text();
    assert.doesNotMatch(html, /<script>alert/);
    assert.match(
      html,
      /<bdi>&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;<\/bdi> invited you/,
    );
    assert.doesNotMatch(html, /"onerror="/);
  });

  it("escapes the paused message", async () => {
    apiAnswers({
      valid: false,
      reason: "PAUSED",
      pausedMessage: { en: "<b>Back</b> soon", ar: "راجعين" },
    });
    const html = await (await get("/i/7KQ4M2XA?lang=en")).text();
    assert.match(html, /&lt;b&gt;Back&lt;\/b&gt; soon/);
  });

  it("escapeHtml covers the five characters", () => {
    assert.equal(escapeHtml(`&<>"'`), "&amp;&lt;&gt;&quot;&#39;");
  });

  it("ignores an unexpected displayCode from the API", async () => {
    apiAnswers({ ...VALID, displayCode: "<img src=x>" });
    const html = await (await get("/i/7KQ4M2XA")).text();
    assert.match(html, />ONSET-7KQ4M2XA</);
    assert.doesNotMatch(html, /<img src=x>/);
  });
});

describe("GET /i/:code — invalid states", () => {
  const cases = [
    [
      "NOT_FOUND",
      404,
      "We couldn&#39;t find this invite",
      "مش لاقيين الدعوة دي",
    ],
    ["USED_UP", 200, "This invite is used up", "الدعوة دي خلصت"],
    ["EXPIRED", 200, "This invite has expired", "صلاحية الدعوة دي خلصت"],
    ["REVOKED", 200, "This invite no longer works", "الدعوة دي مبقتش شغالة"],
    ["PAUSED", 200, "Invites are paused for now", "الدعوات واقفة دلوقتي"],
  ];
  for (const [reason, status, en, ar] of cases) {
    it(`renders ${reason} in both languages, not cached`, async () => {
      apiAnswers({
        valid: false,
        reason,
        ...(reason === "PAUSED" ? { pausedMessage: null } : {}),
      });
      const enRes = await get("/i/7KQ4M2XA?lang=en");
      assert.equal(enRes.status, status);
      assert.equal(enRes.headers.get("cache-control"), "no-store");
      const enHtml = await enRes.text();
      assert.match(enHtml, new RegExp(`<h1>${en}</h1>`));
      assert.doesNotMatch(enHtml, /onset:\/\/|<script/);
      const arHtml = await (await get("/i/7KQ4M2XA?lang=ar")).text();
      assert.match(arHtml, new RegExp(`<h1>${ar}</h1>`));
    });
  }

  it("shows the admin's paused message in the page language", async () => {
    apiAnswers({
      valid: false,
      reason: "PAUSED",
      pausedMessage: { en: "Back on 1 January.", ar: "راجعين يوم 1 يناير." },
    });
    assert.match(
      await (await get("/i/7KQ4M2XA?lang=en")).text(),
      /Back on 1 January\./,
    );
    assert.match(
      await (await get("/i/7KQ4M2XA")).text(),
      /راجعين يوم 1 يناير\./,
    );
  });

  it("falls back to the default paused text when the message lacks the language", async () => {
    apiAnswers({
      valid: false,
      reason: "PAUSED",
      pausedMessage: { en: "Back soon.", ar: "" },
    });
    assert.match(
      await (await get("/i/7KQ4M2XA")).text(),
      /التسجيل بالدعوات واقف مؤقتًا/,
    );
  });

  it("answers NOT_FOUND for an impossible code without calling the API", async () => {
    const res = await get("/i/%3Cscript%3E");
    assert.equal(res.status, 404);
    assert.equal(calls.length, 0);
    assert.match(await res.text(), /مش لاقيين الدعوة دي/);
    assert.equal((await get("/i/")).status, 404);
    assert.equal((await get("/i/%E0%A4%A")).status, 404);
    assert.equal(calls.length, 0);
  });
});

describe("GET /i/:code — API failure", () => {
  it("renders the error state with the code and a retry link on a 5xx", async () => {
    nextResponse = () => new Response("boom", { status: 503 });
    const res = await get("/i/7KQ4M2XA?lang=en");
    assert.equal(res.status, 502);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const html = await res.text();
    assert.match(html, /We couldn&#39;t check this invite/);
    assert.match(html, />ONSET-7KQ4M2XA</);
    assert.match(html, /Try again/);
  });

  it("renders the error state when fetch throws or the body is not the contract", async () => {
    nextResponse = () => {
      throw new TypeError("network");
    };
    assert.equal((await get("/i/7KQ4M2XA")).status, 502);
    apiAnswers({ hello: "world" });
    assert.equal((await get("/i/7KQ4M2XA")).status, 502);
    apiAnswers({ valid: false, reason: "SOMETHING_NEW" });
    assert.equal((await get("/i/7KQ4M2XA")).status, 502);
    nextResponse = () => new Response("not json", { status: 200 });
    assert.equal((await get("/i/7KQ4M2XA")).status, 502);
  });

  it("renders the neutral page, not an error, when the API answers 429", async () => {
    apiAnswers({ code: "OTP_TOO_MANY_ATTEMPTS" }, 429);
    const res = await get("/i/7KQ4M2XA?lang=en");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assertNeutral(await res.text());
  });

  it("refuses a non-https API_ORIGIN", async () => {
    const res = await get("/i/7KQ4M2XA", {
      env: { ...ENV, API_ORIGIN: "http://api.example.test" },
    });
    assert.equal(res.status, 502);
    assert.equal(calls.length, 0);
  });
});

describe("client IP forwarding", () => {
  it("sends the visitor's IP with the shared secret", async () => {
    await get("/i/7KQ4M2XA");
    const headers = calls[0].init.headers;
    assert.equal(headers[CLIENT_IP_HEADER], VISITOR_IP);
    assert.equal(headers[PROXY_SECRET_HEADER], SECRET);
  });
});

describe("GET /i/:code — neutral page when the visitor's IP cannot reach the API", () => {
  // Without the IP, every visitor would share one rate-limit bucket at the API.
  const cases = [
    ["no PROXY_SECRET", { ...ENV, PROXY_SECRET: "" }, {}],
    ["no API_ORIGIN (the public host)", { ...ENV, API_ORIGIN: "" }, {}],
    [
      "API_ORIGIN is api.on-set.app",
      { ...ENV, API_ORIGIN: "https://api.on-set.app" },
      {},
    ],
    [
      "API_ORIGIN is api.on-set.app with a path",
      { ...ENV, API_ORIGIN: "https://API.on-set.app/" },
      {},
    ],
    ["no visitor IP", ENV, { "cf-connecting-ip": "" }],
  ];
  for (const [label, env, headers] of cases) {
    it(`${label}: no API call, the code with Copy and Open in the app`, async () => {
      const res = await get("/i/onset-7kq4-m2xa?lang=en", { env, headers });
      assert.equal(calls.length, 0);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("cache-control"), "no-store");
      const html = await res.text();
      assertNeutral(html);
      assert.match(html, /Join ON-SET with this code/);
      const ar = await (await get("/i/7KQ4M2XA", { env, headers })).text();
      assert.match(ar, /<h1>انضم لـ ON-SET بالكود ده<\/h1>/);
      assert.equal(calls.length, 0);
    });
  }

  it("shows the store buttons", async () => {
    const env = {
      ...ENV,
      PROXY_SECRET: "",
      APP_STORE_URL: "https://apps.apple.com/app/id1",
      PLAY_STORE_URL: "https://play.google.com/store/apps/details?id=app.onset",
    };
    const html = await (await get("/i/7KQ4M2XA?lang=en", { env })).text();
    assert.match(html, /Download on the App Store/);
    assert.match(html, /Get it on Google Play/);
  });

  it("shows only a code of a format that can exist (4 to 24 letters and digits)", async () => {
    const env = { ...ENV, PROXY_SECRET: "" };
    for (const raw of ["ABC", "A".repeat(25)]) {
      const res = await get(`/i/${raw}?lang=en`, { env });
      assert.equal(res.status, 404);
      const html = await res.text();
      assert.match(html, /We couldn&#39;t find this invite/);
      assert.doesNotMatch(html, /<button id="copy"/);
    }
    const campaign = await get("/i/onset-auc-theatre?lang=en", { env });
    assert.equal(campaign.status, 200);
    assert.match(await campaign.text(), />ONSET-AUCTHEATRE</);
    assert.equal(calls.length, 0);
  });
});

describe("/.well-known", () => {
  it("serves apple-app-site-association as JSON for /i/* and /reset-password", async () => {
    const res = await get("/.well-known/apple-app-site-association");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "application/json");
    const body = await res.json();
    const [detail] = body.applinks.details;
    assert.deepEqual(detail.appIDs, ["TEAM123456.app.on-set"]);
    assert.deepEqual(detail.components, [
      { "/": "/i/*" },
      { "/": "/reset-password" },
    ]);
    assert.equal(detail.appID, "TEAM123456.app.on-set");
    assert.deepEqual(detail.paths, ["/i/*", "/reset-password"]);
  });

  it("serves empty applinks without a team id", async () => {
    const res = await get("/.well-known/apple-app-site-association", {
      env: { ...ENV, APPLE_TEAM_ID: "" },
    });
    assert.deepEqual(await res.json(), { applinks: { details: [] } });
  });

  it("serves [] from assetlinks.json without fingerprints", async () => {
    const res = await get("/.well-known/assetlinks.json");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "application/json");
    assert.deepEqual(await res.json(), []);
  });

  it("serves Android App Links with valid fingerprints and drops bad ones", async () => {
    const fp = Array.from({ length: 32 }, (_, i) =>
      i.toString(16).padStart(2, "0"),
    ).join(":");
    const env = { ...ENV, ANDROID_CERT_SHA256: ` ${fp} , not-a-fingerprint,` };
    const body = await (
      await get("/.well-known/assetlinks.json", { env })
    ).json();
    assert.deepEqual(body, [
      {
        relation: ["delegate_permission/common.handle_all_urls"],
        target: {
          namespace: "android_app",
          package_name: "app.onset",
          sha256_cert_fingerprints: [fp.toUpperCase()],
        },
      },
    ]);
  });
});

describe("everything else", () => {
  it("is 404", async () => {
    assert.equal((await get("/")).status, 404);
    assert.equal((await get("/about")).status, 404);
    assert.equal((await get("/.well-known/security.txt")).status, 404);
    assert.equal(calls.length, 0);
  });

  it("redirects / to an https HOME_URL", async () => {
    const res = await get("/", {
      env: { ...ENV, HOME_URL: "https://www.example.test/" },
    });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), "https://www.example.test/");
  });

  it("refuses methods other than GET and HEAD", async () => {
    const res = await get("/i/7KQ4M2XA", { method: "POST" });
    assert.equal(res.status, 405);
    assert.equal(calls.length, 0);
  });

  it("answers HEAD without a body", async () => {
    const res = await get("/i/7KQ4M2XA", { method: "HEAD" });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "");
  });
});
