import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "node:test";

import worker from "../index.js";
import { CLIENT_IP_HEADER, PROXY_SECRET_HEADER } from "../lib/api.js";
import { checkNewPassword, parseResetToken } from "../lib/reset.js";
import { renderResetPage } from "../lib/reset-page.js";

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
const TOKEN = "Zx9_k-Qw3.eRt~yU1iOp2aSd4fGh5jKl";
// Characters that change under form and JSON encoding, and HTML specials.
const PASSWORD = `S3cret pass+word&<"x">`;
const RESET_URL = "https://api.example.test/v1/auth/password/reset";
const TOKEN_PAIR = {
  accessToken: "access",
  refreshToken: "refresh",
  expiresIn: 900,
};

let realFetch;
let calls;
let nextResponse;

beforeEach(() => {
  realFetch = globalThis.fetch;
  calls = [];
  nextResponse = () => Response.json(TOKEN_PAIR);
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return nextResponse();
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

function apiAnswers(body, status) {
  nextResponse = () => Response.json(body, { status });
}

function get(path, { headers = {}, env = ENV, method = "GET" } = {}) {
  return worker.fetch(
    new Request(`https://on-set.app${path}`, {
      method,
      headers: { "cf-connecting-ip": VISITOR_IP, ...headers },
    }),
    env,
  );
}

function post(
  fields,
  { query = "?lang=en", headers = {}, env = ENV, body } = {},
) {
  return worker.fetch(
    new Request(`https://on-set.app/reset-password${query}`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "cf-connecting-ip": VISITOR_IP,
        ...headers,
      },
      body: body ?? new URLSearchParams(fields).toString(),
    }),
    env,
  );
}

const form = (overrides = {}) => ({
  token: TOKEN,
  password: PASSWORD,
  confirm: PASSWORD,
  ...overrides,
});

function inline(html, tag) {
  return new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(html)?.[1];
}

function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("base64");
}

/** The headers every /reset-password page carries. */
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
    "form-action 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ]) {
    assert.ok(csp.includes(directive), `CSP has ${directive}`);
  }
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|nonce-/);
}

/** The form, with the token in the hidden field and the password nowhere. */
function assertForm(html) {
  assert.match(
    html,
    /<form class="panel" method="post" action="\/reset-password\?lang=(en|ar)"/,
  );
  assert.match(
    html,
    new RegExp(`<input type="hidden" name="token" value="${TOKEN}">`),
  );
  assert.match(html, /<input id="password" name="password" type="password"/);
  assert.match(html, /<input id="confirm" name="confirm" type="password"/);
  assert.match(
    html,
    new RegExp(
      `href="onset://auth/reset-password\\?token=${TOKEN.replace(/\./g, "\\.")}"`,
    ),
  );
  assertNoPassword(html);
}

function assertNoPassword(html) {
  assert.ok(!html.includes("S3cret"), "the password is not in the page");
}

function assertNoForm(html) {
  assert.doesNotMatch(html, /<form|<script/);
  assert.ok(!html.includes(TOKEN), "the token is not in the page");
}

describe("GET /reset-password", () => {
  it("renders the Arabic form by default and calls nothing", async () => {
    const res = await get(`/reset-password?token=${TOKEN}`);
    assert.equal(res.status, 200);
    assertPageHeaders(res);
    assert.equal(res.headers.get("content-language"), "ar");
    const html = await res.text();
    assert.match(html, /<html lang="ar" dir="rtl">/);
    assert.match(html, /<h1>اختار باسورد جديد<\/h1>/);
    assert.match(html, />افتح في التطبيق</);
    assertForm(html);
    assert.match(html, /<meta name="robots" content="noindex, nofollow">/);
    assert.match(html, new RegExp(`href="\\?token=${TOKEN}&amp;lang=en"`));
    assert.equal(calls.length, 0);
  });

  it("renders English with ?lang=en or an English Accept-Language", async () => {
    const res = await get(`/reset-password?token=${TOKEN}&lang=en`);
    const html = await res.text();
    assert.match(html, /<html lang="en" dir="ltr">/);
    assert.match(html, /<h1>Set a new password<\/h1>/);
    assert.match(html, /Open in the app/);
    assert.match(html, />Save new password</);
    assert.match(html, /At least 8 characters\./);
    assert.match(html, new RegExp(`href="\\?token=${TOKEN}&amp;lang=ar"`));
    const byHeader = await get(`/reset-password?token=${TOKEN}`, {
      headers: { "accept-language": "en-GB,en;q=0.9" },
    });
    assert.equal(byHeader.headers.get("content-language"), "en");
  });

  it("allows exactly the inline style and script by hash", async () => {
    const res = await get(`/reset-password?token=${TOKEN}&lang=en`);
    const csp = res.headers.get("content-security-policy");
    const html = await res.text();
    const style = inline(html, "style");
    const script = inline(html, "script");
    assert.ok(style && script);
    assert.ok(csp.includes(`style-src 'sha256-${sha256(style)}'`), csp);
    assert.ok(csp.includes(`script-src 'sha256-${sha256(script)}'`), csp);
    assert.doesNotMatch(html, /<script[^>]+src=|<link|<img|@import|url\(/);
  });

  it("works without JavaScript: Show passwords stays hidden until the script runs", async () => {
    const html = await (
      await get(`/reset-password?token=${TOKEN}&lang=en`)
    ).text();
    assert.match(html, /<label class="show" hidden><input id="show"/);
    assert.match(html, /<button class="button primary" type="submit">/);
  });

  it("accepts a trailing slash", async () => {
    const res = await get(`/reset-password/?token=${TOKEN}`);
    assert.equal(res.status, 200);
  });

  const badTokens = [
    ["no token", ""],
    ["an empty token", "?token="],
    ["a short token", "?token=abc123"],
    ["a long token", `?token=${"a".repeat(257)}`],
    ["HTML", `?token=${encodeURIComponent(`"><script>alert(1)</script>`)}`],
    ["a space", `?token=${encodeURIComponent(`${TOKEN} x`)}`],
    ["a slash", `?token=${encodeURIComponent(`${TOKEN}/x`)}`],
    ["non-ASCII", `?token=${encodeURIComponent(`${TOKEN}ك`)}`],
  ];
  for (const [label, query] of badTokens) {
    it(`shows the neutral invalid-link page for ${label}`, async () => {
      const res = await get(
        `/reset-password${query}${query ? "&" : "?"}lang=en`,
      );
      assert.equal(res.status, 400);
      assertPageHeaders(res);
      const html = await res.text();
      assert.match(html, /<h1>This link isn&#39;t valid<\/h1>/);
      assert.match(html, /Ask for a new one in the app\./);
      assert.match(html, /href="onset:\/\/"/);
      assert.match(html, /href="\?lang=ar"/);
      assert.doesNotMatch(html, /<form|<script|alert/);
      assert.equal(calls.length, 0);
    });
  }

  it("shows the invalid-link page in Arabic", async () => {
    const html = await (await get("/reset-password")).text();
    assert.match(html, /<h1>اللينك ده مش شغّال<\/h1>/);
    assert.match(html, /اطلب لينك جديد من التطبيق\./);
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

describe("POST /reset-password — checked before the API", () => {
  it("refuses two different passwords without calling the API", async () => {
    const res = await post(form({ confirm: "S3cret-something-else" }));
    assert.equal(res.status, 400);
    assertPageHeaders(res);
    const html = await res.text();
    assert.match(
      html,
      /<p id="confirm-error" class="error" role="alert">The two passwords don&#39;t match\.<\/p>/,
    );
    assert.match(html, /id="confirm"[^>]* aria-invalid="true"/);
    assertForm(html);
    assert.equal(calls.length, 0);
  });

  it("refuses a password under 8 characters without calling the API", async () => {
    const res = await post(form({ password: "S3cret7", confirm: "S3cret7" }));
    assert.equal(res.status, 400);
    const html = await res.text();
    assert.match(
      html,
      /<p id="password-error" class="error" role="alert">Use at least 8 characters\.<\/p>/,
    );
    assert.match(
      html,
      /id="password"[^>]* aria-invalid="true" aria-describedby="password-hint password-error"/,
    );
    assertForm(html);
    assert.equal(calls.length, 0);
  });

  it("refuses a password over 128 characters without calling the API", async () => {
    const long = `S3cret${"x".repeat(123)}`; // 129 characters
    const res = await post(form({ password: long, confirm: long }));
    assert.equal(res.status, 400);
    assertPageHeaders(res);
    const html = await res.text();
    assert.match(
      html,
      /<p id="password-error" class="error" role="alert">Use at most 128 characters\.<\/p>/,
    );
    assert.match(html, /id="password"[^>]* aria-invalid="true"/);
    assertForm(html);
    assert.equal(calls.length, 0);
    const ar = await (
      await post(form({ password: long, confirm: long }), { query: "?lang=ar" })
    ).text();
    assert.match(ar, /استخدم 128 حرف بالكتير\./);
    assert.equal(calls.length, 0);
  });

  it("sends a password of exactly 128 characters", async () => {
    const max = `S3cret${"x".repeat(122)}`;
    const res = await post(form({ password: max, confirm: max }));
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(calls[0].init.body).password, max);
  });

  it("counts characters, not UTF-16 units or bytes", () => {
    assert.equal(checkNewPassword("😀😀😀😀", "😀😀😀😀"), "tooShort");
    const emoji128 = "😀".repeat(128); // 256 UTF-16 units, 512 bytes
    assert.equal(checkNewPassword(emoji128, emoji128), null);
    const emoji129 = "😀".repeat(129);
    assert.equal(checkNewPassword(emoji129, emoji129), "tooLong");
    const arabic128 = "ك".repeat(128); // 256 bytes in UTF-8
    assert.equal(checkNewPassword(arabic128, arabic128), null);
    assert.equal(checkNewPassword("كلمة سر طويلة", "كلمة سر طويلة"), null);
    assert.equal(checkNewPassword("12345678", "12345679"), "mismatch");
  });

  it("shows the Arabic message in Arabic", async () => {
    const html = await (
      await post(form({ confirm: "S3cret-x" }), { query: "?lang=ar" })
    ).text();
    assert.match(html, /الباسوردين مش زي بعض\./);
    assert.match(html, /action="\/reset-password\?lang=ar"/);
  });

  it("shows the invalid-link page for a missing or malformed token", async () => {
    for (const token of [undefined, "", "short", `"><b>${TOKEN}`]) {
      const fields = form({ token });
      if (token === undefined) delete fields.token;
      const res = await post(fields);
      assert.equal(res.status, 400);
      const html = await res.text();
      assert.match(html, /This link isn&#39;t valid/);
      assert.doesNotMatch(html, /<form|<b>/);
      assertNoPassword(html);
    }
    assert.equal(calls.length, 0);
  });

  it("refuses a body that is not a form or is too large", async () => {
    const json = await post(null, {
      headers: { "content-type": "application/json" },
      body: JSON.stringify(form()),
    });
    assert.equal(json.status, 400);
    const big = await post(form({ password: "x".repeat(9000) }));
    assert.equal(big.status, 400);
    assert.match(await big.text(), /This link isn&#39;t valid/);
    assert.equal(calls.length, 0);
  });
});

describe("POST /reset-password — the API", () => {
  it("sends the token and password as JSON with the visitor's IP", async () => {
    await post(form());
    assert.equal(calls.length, 1);
    const [{ url, init }] = calls;
    assert.equal(url, RESET_URL);
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "manual");
    assert.equal(init.headers["content-type"], "application/json");
    assert.equal(init.headers[CLIENT_IP_HEADER], VISITOR_IP);
    assert.equal(init.headers[PROXY_SECRET_HEADER], SECRET);
    assert.deepEqual(JSON.parse(init.body), {
      token: TOKEN,
      password: PASSWORD,
    });
  });

  it("shows success and ignores the TokenPair", async () => {
    const res = await post(form());
    assert.equal(res.status, 200);
    assertPageHeaders(res);
    const html = await res.text();
    assert.match(html, /<h1>Your password is changed<\/h1>/);
    assert.match(html, /Sign in in the app with your new password\./);
    assert.match(
      html,
      /<a class="button primary" href="onset:\/\/">Open in the app<\/a>/,
    );
    assertNoForm(html);
    assertNoPassword(html);
    assert.doesNotMatch(html, /access|refresh/);
  });

  it("shows success in Arabic", async () => {
    const html = await (await post(form(), { query: "" })).text();
    assert.match(html, /<h1>الباسورد اتغيّر<\/h1>/);
    assert.match(html, /سجّل دخولك في التطبيق بالباسورد الجديد\./);
  });

  it("RESET_TOKEN_INVALID: expired or already used, no form", async () => {
    apiAnswers({ code: "RESET_TOKEN_INVALID" }, 400);
    const res = await post(form());
    assert.equal(res.status, 400);
    assertPageHeaders(res);
    const html = await res.text();
    assert.match(
      html,
      /<h1>This link has expired or was already used<\/h1>\n<p class="intro">Ask for a new one in the app\.<\/p>/,
    );
    assertNoForm(html);
    assertNoPassword(html);
    const ar = await (await post(form(), { query: "?lang=ar" })).text();
    assert.match(ar, /صلاحية اللينك ده خلصت أو اتستخدم قبل كده/);
  });

  it("RESET_TOKEN_EXPIRED: expired, no form", async () => {
    apiAnswers({ code: "RESET_TOKEN_EXPIRED" }, 400);
    const res = await post(form());
    assert.equal(res.status, 400);
    assertPageHeaders(res);
    const html = await res.text();
    assert.match(
      html,
      /<h1>This link has expired<\/h1>\n<p class="intro">Ask for a new one in the app\.<\/p>/,
    );
    assert.doesNotMatch(html, /already used/);
    assertNoForm(html);
    const ar = await (await post(form(), { query: "?lang=ar" })).text();
    assert.match(ar, /<h1>صلاحية اللينك ده خلصت<\/h1>/);
  });

  it("403 ACCOUNT_LOCKED: its own page, no form, no token", async () => {
    apiAnswers({ code: "ACCOUNT_LOCKED" }, 403);
    const res = await post(form());
    assert.equal(res.status, 403);
    assertPageHeaders(res);
    const html = await res.text();
    assert.match(
      html,
      /<h1>This account can&#39;t be used<\/h1>\n<p class="intro">Contact support from the app\.<\/p>/,
    );
    assert.match(
      html,
      /<a class="button primary" href="onset:\/\/">Open in the app<\/a>/,
    );
    assert.doesNotMatch(html, /Something went wrong|Try again/);
    assertNoForm(html);
    assertNoPassword(html);
    const ar = await (await post(form(), { query: "?lang=ar" })).text();
    assert.match(ar, /<h1>الحساب ده مينفعش يتستخدم<\/h1>/);
    assert.match(ar, /كلّم الدعم من التطبيق\./);
  });

  it("WEAK_PASSWORD: the form again with the message", async () => {
    apiAnswers({ code: "WEAK_PASSWORD" }, 400);
    const res = await post(form());
    assert.equal(res.status, 400);
    const html = await res.text();
    assert.match(
      html,
      /id="password-error" class="error" role="alert">Choose a stronger password, at least 8 characters\./,
    );
    assertForm(html);
  });

  it("429: the form again, try later", async () => {
    apiAnswers({ code: "OTP_TOO_MANY_ATTEMPTS" }, 429);
    const res = await post(form());
    assert.equal(res.status, 429);
    assertPageHeaders(res);
    const html = await res.text();
    assert.match(
      html,
      /id="form-error" class="error" role="alert">Too many tries\. Wait a few minutes and try again\./,
    );
    assertForm(html);
  });

  it("500: the form again with a generic error", async () => {
    nextResponse = () => new Response("boom", { status: 500 });
    const res = await post(form());
    assert.equal(res.status, 502);
    assertPageHeaders(res);
    const html = await res.text();
    assert.match(
      html,
      /id="form-error" class="error" role="alert">Something went wrong and your password wasn&#39;t changed\. Try again\./,
    );
    assertForm(html);
  });

  it("treats every other answer as a failure", async () => {
    const answers = [
      () => {
        throw new TypeError("network");
      },
      () => Response.json({ code: "VALIDATION_FAILED" }, { status: 400 }),
      () => Response.json({ code: "constructor" }, { status: 400 }),
      () => new Response("not json", { status: 400 }),
      () => Response.json({ code: "UNAUTHORIZED" }, { status: 401 }),
      () => Response.json({ code: "FORBIDDEN" }, { status: 403 }),
      () => Response.json({ code: "ACCOUNT_LOCKED" }, { status: 400 }),
      () => new Response(null, { status: 302, headers: { location: "/x" } }),
      () => new Response("", { status: 503 }),
    ];
    for (const answer of answers) {
      nextResponse = answer;
      const res = await post(form());
      assert.equal(res.status, 502);
      assert.match(await res.text(), /Something went wrong/);
    }
  });

  it("logs nothing", async () => {
    const original = { ...console };
    const logged = [];
    for (const level of ["log", "info", "warn", "error", "debug"]) {
      console[level] = (...args) => logged.push(args);
    }
    try {
      await get(`/reset-password?token=${TOKEN}`);
      await post(form());
      apiAnswers({ code: "RESET_TOKEN_INVALID" }, 400);
      await post(form());
      nextResponse = () => {
        throw new TypeError("network");
      };
      await post(form());
    } finally {
      Object.assign(console, original);
    }
    assert.deepEqual(logged, []);
  });
});

describe("/reset-password — other requests", () => {
  it("refuses other methods", async () => {
    const res = await get("/reset-password", { method: "PUT" });
    assert.equal(res.status, 405);
    assert.equal(res.headers.get("allow"), "GET, HEAD, POST");
    assert.equal(calls.length, 0);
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
});

describe("/reset-password — without the visitor's IP: Open in the app only", () => {
  // Every web reset would share one per-IP bucket at the API: no form, no call.
  const cases = [
    ["no PROXY_SECRET", { ...ENV, PROXY_SECRET: "" }, {}],
    ["no API_ORIGIN (the public host)", { ...ENV, API_ORIGIN: "" }, {}],
    [
      "API_ORIGIN is api.on-set.app",
      { ...ENV, API_ORIGIN: "https://api.on-set.app" },
      {},
    ],
    [
      "a non-https API_ORIGIN",
      { ...ENV, API_ORIGIN: "http://api.example.test" },
      {},
    ],
    ["no visitor IP", ENV, { "cf-connecting-ip": "" }],
  ];
  const appLink = `href="onset://auth/reset-password?token=${TOKEN}"`;

  for (const [label, env, headers] of cases) {
    it(`${label}: GET shows Open in the app and no form`, async () => {
      const res = await get(`/reset-password?token=${TOKEN}&lang=en`, {
        env,
        headers,
      });
      assert.equal(res.status, 200);
      assertPageHeaders(res);
      const html = await res.text();
      assert.match(html, /<h1>Set a new password<\/h1>/);
      assert.match(
        html,
        /<p class="intro">Set your new password in the app\. Tap Open in the app\.<\/p>/,
      );
      assert.ok(html.includes(`<a class="button primary" ${appLink}>`));
      assert.doesNotMatch(html, /<form|<input|<script/);
      assert.equal(calls.length, 0);
    });

    it(`${label}: POST calls nothing, whatever the form says`, async () => {
      for (const fields of [form(), form({ confirm: "S3cret-other" })]) {
        const res = await post(fields, { env, headers });
        assert.equal(res.status, 503);
        assertPageHeaders(res);
        const html = await res.text();
        assert.match(html, /Set your new password in the app\./);
        assert.ok(html.includes(appLink));
        assert.doesNotMatch(html, /<form|<input|<script|match/);
        assertNoPassword(html);
      }
      assert.equal(calls.length, 0);
    });
  }

  it("is in Arabic too", async () => {
    const env = { ...ENV, PROXY_SECRET: "" };
    const html = await (
      await get(`/reset-password?token=${TOKEN}`, { env })
    ).text();
    assert.match(html, /<h1>اختار باسورد جديد<\/h1>/);
    assert.match(html, /اختار الباسورد الجديد من التطبيق\./);
  });

  it("with the IP headers possible, the form is back and the API gets them", async () => {
    const html = await (await get(`/reset-password?token=${TOKEN}`)).text();
    assertForm(html);
    await post(form());
    assert.equal(calls.length, 1);
    assert.equal(calls[0].init.headers[CLIENT_IP_HEADER], VISITOR_IP);
    assert.equal(calls[0].init.headers[PROXY_SECRET_HEADER], SECRET);
  });
});

describe("/reset-password — Open in the app on Android and elsewhere", () => {
  const ANDROID_UA =
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
  const IPHONE_UA =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
  const intent = (pkg = "app.onset") =>
    `href="intent://auth/reset-password?token=${TOKEN}#Intent;scheme=onset;package=${pkg};end"`;

  it("Android: an intent: URL pinned to the app's package, never onset:// with the token", async () => {
    const html = await (
      await get(`/reset-password?token=${TOKEN}&lang=en`, {
        headers: { "user-agent": ANDROID_UA },
      })
    ).text();
    assert.ok(
      html.includes(`<a class="button" ${intent()}>Open in the app</a>`),
    );
    assert.doesNotMatch(html, /onset:\/\/auth/);
    assert.match(html, /<form /);
  });

  it("Android without the IP headers: the intent link is the only action", async () => {
    const html = await (
      await get(`/reset-password?token=${TOKEN}&lang=en`, {
        env: { ...ENV, PROXY_SECRET: "" },
        headers: { "user-agent": ANDROID_UA },
      })
    ).text();
    assert.ok(html.includes(`<a class="button primary" ${intent()}>`));
    assert.doesNotMatch(html, /onset:\/\/auth|<form/);
  });

  it("Android: the package comes from ANDROID_PACKAGE when it is a package name", async () => {
    const custom = await (
      await get(`/reset-password?token=${TOKEN}`, {
        env: { ...ENV, ANDROID_PACKAGE: "com.example.onset" },
        headers: { "user-agent": ANDROID_UA },
      })
    ).text();
    assert.ok(custom.includes(intent("com.example.onset")));
    for (const bad of ["", "evil;end", "app"]) {
      const html = await (
        await get(`/reset-password?token=${TOKEN}`, {
          env: { ...ENV, ANDROID_PACKAGE: bad },
          headers: { "user-agent": ANDROID_UA },
        })
      ).text();
      assert.ok(
        html.includes(intent()),
        `falls back for ${JSON.stringify(bad)}`,
      );
    }
  });

  it("iOS and desktop: onset://auth/reset-password?token=…", async () => {
    for (const ua of [IPHONE_UA, "Mozilla/5.0 (Macintosh)", ""]) {
      const html = await (
        await get(`/reset-password?token=${TOKEN}`, {
          headers: { "user-agent": ua },
        })
      ).text();
      assert.ok(
        html.includes(`href="onset://auth/reset-password?token=${TOKEN}"`),
      );
      assert.doesNotMatch(html, /intent:/);
    }
  });

  it("pages without a token keep plain onset://, on Android too", async () => {
    const headers = { "user-agent": ANDROID_UA };
    const done = await (await post(form(), { headers })).text();
    assert.match(done, /<a class="button primary" href="onset:\/\/">/);
    apiAnswers({ code: "RESET_TOKEN_EXPIRED" }, 400);
    const expired = await (await post(form(), { headers })).text();
    assert.match(expired, /<a class="button primary" href="onset:\/\/">/);
    const invalid = await (await get("/reset-password", { headers })).text();
    assert.match(invalid, /<a class="button primary" href="onset:\/\/">/);
    for (const html of [done, expired, invalid]) {
      assert.doesNotMatch(html, /intent:|token=/);
    }
  });
});

describe("token shape and escaping", () => {
  it("accepts URL-safe tokens of 16 to 256 characters", () => {
    assert.equal(parseResetToken(TOKEN), TOKEN);
    assert.equal(parseResetToken("a".repeat(16)), "a".repeat(16));
    assert.equal(parseResetToken("a".repeat(256)), "a".repeat(256));
    assert.equal(parseResetToken("a".repeat(15)), null);
    assert.equal(parseResetToken("a".repeat(257)), null);
    assert.equal(parseResetToken(`${"a".repeat(16)}=`), null);
    assert.equal(parseResetToken(null), null);
  });

  it("HTML-escapes the token wherever the page writes it", () => {
    const token = `"><script>alert(1)</script>&'`;
    const html = renderResetPage({
      lang: "en",
      view: { state: "FORM", token },
      switchHref: null,
    });
    assert.doesNotMatch(html, /<script>alert/);
    assert.match(
      html,
      /name="token" value="&quot;&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;&amp;&#39;">/,
    );
    assert.match(
      html,
      /href="onset:\/\/auth\/reset-password\?token=%22%3E%3Cscript%3Ealert\(1\)%3C%2Fscript%3E%26&#39;"/,
    );
  });

  it("escapes the token inside the Android intent: URL", () => {
    const token = `x;package=evil;end#Intent;scheme=evil;end"<`;
    const html = renderResetPage({
      lang: "en",
      view: { state: "APP_ONLY", token },
      switchHref: null,
      androidPackage: "app.onset",
    });
    const href = /<a class="button primary" href="([^"]*)">/.exec(html)[1];
    assert.equal(
      href,
      "intent://auth/reset-password?token=x%3Bpackage%3Devil%3Bend%23Intent%3Bscheme%3Devil%3Bend%22%3C#Intent;scheme=onset;package=app.onset;end",
    );
    assert.equal(href.split("#").length, 2);
  });
});
