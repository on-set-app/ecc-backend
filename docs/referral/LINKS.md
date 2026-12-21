# Invite links: `https://on-set.app/i/<CODE>`

The Worker `on-set-invite-links` (`infra/workers/invite-links/`) serves four things on the apex
`on-set.app` (the password reset page has its own section below):

| Path | What |
|---|---|
| `GET /i/:code` | The invite page. Normalises the code (CONTRACT §1). **With inviter details on** (step 6) it calls `GET /v1/referrals/:code` (§3) and shows the inviter's first name and photo (or the partner name), the code as `ONSET-XXXXXXXX` with a Copy button, **Open in the app** (`onset://i/<code>`), the store buttons, or a clear message for `NOT_FOUND`, `USED_UP`, `EXPIRED`, `REVOKED`, `PAUSED` (with the admin's paused message) and API failure. **Otherwise**, and whenever the API answers 429, it makes no claim about the code: a neutral page with the code in large type (only a format that can exist: 4–24 letters and digits), Copy, Open in the app and the store buttons, no inviter details. Arabic first; `?lang=en` or an English `Accept-Language` gives English. |
| `GET` / `POST /reset-password` | The web fallback for the "Forgot password" email link: [Password reset link](#password-reset-link). |
| `GET /.well-known/apple-app-site-association` | iOS Universal Links: `LY8LHRDJ97.app.on-set`, paths `/i/*` and `/reset-password`. |
| `GET /.well-known/assetlinks.json` | Android App Links for `app.onset` (the whole domain; the app's intent filter picks the paths). `[]` until a fingerprint is set. |

When the app is installed and the links are verified, tapping `https://on-set.app/i/<CODE>`
opens the app directly and the page is never shown. The page is for everyone else, and for
in-app browsers that don't hand links to apps.

The page loads no fonts, scripts or trackers from anywhere, sets no cookies and records nothing.
Valid pages are cached for 60 s in the browser; every other state is `no-store`. Pages are
`noindex`.

## What the owner must do before links work

1. **DNS for the apex.** A Worker route runs only when the hostname goes through Cloudflare's
   proxy. In the Cloudflare dashboard, check `on-set.app` (the apex, not a subdomain) has an
   A, AAAA or CNAME record with the orange cloud on. Email Routing's MX records don't count. If
   there is none, add **AAAA `on-set.app` → `100::`, Proxied**. (OpenTofu doesn't manage this
   record today; if you want it in code, add a `cloudflare_dns_record` to
   `infra/modules/cloudflare`.) If the apex already serves a website, nothing changes for it: the
   Worker only takes `/i/*`, `/reset-password*` and the two `.well-known` files (the routes in
   `wrangler.jsonc`; a deploy adds new ones, nothing to do by hand).
2. **Cloudflare API token** (repository secret `CLOUDFLARE_API_TOKEN`, already used by the proxy
   job) needs **Workers Routes: Edit** on the `on-set.app` zone, as `docs/infra.md` step 7 lists.
3. **iOS** (Apple Developer, team `LY8LHRDJ97`, from `ecc-mobile/app.json`):
   - Turn on the **Associated Domains** capability for the App ID `app.on-set`.
   - In `ecc-mobile`, add `"associatedDomains": ["applinks:on-set.app"]` under `expo.ios` and
     handle the `/i/[code]` route in the app (same as `onset://i/<code>`) and
     `/reset-password?token=…` (same as `onset://auth/reset-password?token=…`), then ship a
     build. (Not done here; it's the mobile repo.)
   - Apple caches the file through its CDN; after the first deploy, check
     `https://app-site-association.cdn-apple.com/a/v1/on-set.app`.
4. **Android** (package `app.onset`, from `ecc-mobile/app.json`):
   - Get the **SHA-256 certificate fingerprint** of the app signing key: Play Console → App
     integrity → App signing key certificate (add the upload key's too if builds installed
     outside Play should open links). Put them, comma-separated, in `ANDROID_CERT_SHA256` in
     `infra/workers/invite-links/wrangler.jsonc`. Not a secret.
   - In `ecc-mobile`, add an `intentFilters` entry under `expo.android` with `autoVerify: true`,
     scheme `https`, host `on-set.app`, and two `data` entries: `pathPrefix: "/i/"` and
     `path: "/reset-password"`; handle both in the app and ship a build.
5. **Store URLs.** None is in the repos yet, so both buttons are hidden. Set in
   `wrangler.jsonc`:
   - `APP_STORE_URL`: `https://apps.apple.com/app/id<App Store Connect Apple ID>` once the app is
     public on the App Store (TestFlight links don't belong here).
   - `PLAY_STORE_URL`: `https://play.google.com/store/apps/details?id=app.onset` once the app is
     published on Google Play.
6. **Inviter details on the page** (optional for invites; **required for the password reset
   form**, see [Password reset link](#password-reset-link)). The API allows 10 invalid code
   lookups per IP per hour. The page may look a code up only when it can pass the visitor's real IP the way the API
   proxy does (`x-onset-client-ip` + `x-onset-proxy-secret`); otherwise every visitor would look
   like the same Cloudflare address, and ten bad links would lock every invite page for an hour.
   So until both of these are set, the page shows the neutral version (the code, Copy, Open in
   the app, stores) and calls nothing:
   - the Worker secret **`PROXY_SECRET`**, the same value as the GCP secret
     `proxy-shared-secret`:
     ```sh
     cd infra/workers/invite-links
     printf %s "$PROXY" | npx wrangler@4.153.0 secret put PROXY_SECRET
     ```
   - the repository variable **`API_RUN_URL`** (the Cloud Run URL), which `deploy.yml` passes as
     `API_ORIGIN`. The Worker never looks codes up through `api.on-set.app`: the API proxy there
     drops both headers from anyone who calls it.

   With both set, the page shows who invited the visitor and whether the code still works. If the
   API answers 429 anyway, that visitor gets the neutral page, never a "too many tries" error.
   (A separate secret for this Worker, instead of reusing `proxy-shared-secret`, would need the
   API to accept a second proxy secret; not done.)
7. **Merge to `main`.** `deploy.yml`'s `links` job runs the Worker tests, deploys the Worker when
   `infra/workers/invite-links/**` changed (or on a manual run) and checks that
   `https://on-set.app/.well-known/apple-app-site-association` answers. That check fails until
   step 1 is done.

## Checking it by hand

```sh
curl -sI https://on-set.app/.well-known/apple-app-site-association   # 200, application/json
curl -s  https://on-set.app/.well-known/assetlinks.json
curl -s  'https://on-set.app/i/onset-7kq4m2xa?lang=en' | head -40
curl -sI 'https://on-set.app/reset-password?token=not-a-real-token-123&lang=en'   # 200, no-store
```

## Tests

```sh
cd infra/workers/invite-links && node --test
```

No dependencies (`node:test`, Node 22). They cover normalisation, every state in both languages,
the neutral page (no secret, public API host, no visitor IP, a 429), HTML escaping, the CSP
nonce, IP forwarding, both `.well-known` files and the 404s; and for `/reset-password`
(`test/reset.test.js`) the token shape, the local checks (no API call), every API answer, the
headers and CSP hashes, escaping, and that the password is never in the page. The backend's
`pnpm lint`, `pnpm typecheck` and Jest don't look at `infra/`.

## Password reset link

"Forgot password" emails `https://on-set.app/reset-password?token=<token>` (60 minutes, single
use). With the app installed and the domain verified (steps 3 and 4), iOS and Android open the
app's "Set a new password" screen and the page is never shown. Everyone else, and in-app
browsers that keep links to themselves, get the page (`lib/reset.js`, `lib/reset-page.js`).

**The web form needs `PROXY_SECRET` and `API_RUN_URL` (step 6).** The API limits reset attempts
per IP, and only with both can the Worker pass the visitor's IP on. Without them every web
reset would share the Worker's one bucket, and a few dozen junk posts an hour would shut the
form for everyone. So until both are set (or if `API_ORIGIN` is `api.on-set.app`, or there is no
visitor IP), the page has no form and calls nothing: it shows "Set a new password. Set your
new password in the app. Tap Open in the app." with only **Open in the app**, the way the
invite page goes neutral. A POST then gets the same page with a 503.

With both set:

| Request | Page |
|---|---|
| `GET ?token=…` | "Set a new password": **Open in the app** and a form (new password, type it again, save). The token is checked for shape only: 16–256 characters from `A–Z a–z 0–9 - _ . ~`. GET never calls the API, so mail scanners and link previews can't use the link up. |
| `GET` without a token, or a malformed one | 400 "This link isn't valid. Ask for a new one in the app." |
| `POST` (form: `token`, `password`, `confirm`) | Checked first, without calling the API: same twice, 8 to 128 characters (counted in characters, the API's limits); otherwise the form again with "Use at least 8 characters." or "Use at most 128 characters." Then the Worker calls `POST /v1/auth/password/reset` `{ token, password }` (server side, no CORS, with the visitor's IP) and shows: |
| → 2xx | "Your password is changed. Sign in in the app with your new password." + Open in the app (`onset://`). The TokenPair in the body is ignored. |
| → 400 `RESET_TOKEN_INVALID` | "This link has expired or was already used. Ask for a new one in the app." |
| → 400 `RESET_TOKEN_EXPIRED` | "This link has expired. Ask for a new one in the app." |
| → 403 `ACCOUNT_LOCKED` | "This account can't be used. Contact support from the app." + Open in the app (`onset://`). No form: the link is used up. |
| → 400 `WEAK_PASSWORD` | The form again: "Choose a stronger password, at least 8 characters." |
| → 429 | The form again: "Too many tries. Wait a few minutes and try again." |
| → anything else (5xx, other 400/403 codes, timeout after 10 s, network) | 502, the form again: "Something went wrong and your password wasn't changed. Try again." |

**Open in the app with the token.** Any installed app can register the `onset://` scheme, so a
plain `onset://…?token=` link could hand a live token to another app. Android visitors
(User-Agent contains `Android`) get an intent URL pinned to the package instead:
`intent://auth/reset-password?token=<token>#Intent;scheme=onset;package=app.onset;end`
(`ANDROID_PACKAGE`; Chrome opens Play if the app is missing). Everyone else gets
`onset://auth/reset-password?token=<token>`; on iOS the universal link is the main way in, and
this button is only a fallback. The done, invalid-link and account-locked pages carry no token
and use plain `onset://`.

Arabic first, `?lang=en` or an English `Accept-Language` gives English; the form posts to
`/reset-password?lang=<lang>` so the answer stays in the same language. It works without
JavaScript; one inline script only shows a "Show passwords" checkbox. The password is never
written back into a page; the token appears only in the hidden field and the two GET links
(Open in the app, the language switch), HTML-escaped.

Every response is `Cache-Control: no-store`, `Referrer-Policy: no-referrer` (the token is in the
URL), `X-Robots-Tag: noindex, nofollow`, `X-Frame-Options: DENY`, `X-Content-Type-Options:
nosniff`, and `Content-Security-Policy: default-src 'none'; style-src 'sha256-…'; script-src
'sha256-…'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'` (the hashes of the one
inline style and script). No cookies. The Worker logs nothing, and `wrangler.jsonc` sets
`observability.redact_query_string` so Workers Logs never hold a `?token=`.

**What has to happen for it to work**

- **Owner:** nothing new in DNS if step 1 is done (the apex already routes to the Worker). The
  route `on-set.app/reset-password*` is in `wrangler.jsonc` and goes live with the next deploy
  (step 7; the API token's Workers Routes: Edit from step 2 covers it). For the web form, set
  **`PROXY_SECRET` and `API_RUN_URL` (step 6)**; without them the page offers only Open in the
  app.
- **Backend:** the email link is exactly `https://on-set.app/reset-password?token=<token>`, the
  token 16–256 URL-safe characters (`A–Z a–z 0–9 - _ . ~`), and the endpoint answers as above.
  A token the page rejects for its shape is never sent to the API.
- **iOS app:** `applinks:on-set.app` (already needed for invites, step 3) and handling of the
  `/reset-password` path, opening the same screen as `onset://auth/reset-password?token=…`.
  The AASA already lists `/reset-password`; Apple matches the path only, so `?token=` is fine.
- **Android app:** the `path: "/reset-password"` entry in the verified intent filter (step 4),
  and the `onset` scheme intent filter must accept `auth/reset-password` so the pinned intent
  link resolves. `assetlinks.json` needs no change.
