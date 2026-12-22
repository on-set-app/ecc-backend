# Invite links: `https://on-set.app/i/<CODE>`

The Worker `on-set-invite-links` (`infra/workers/invite-links/`) serves four things on the apex
`on-set.app` (the retired password reset page has its own section below):

| Path | What |
|---|---|
| `GET /i/:code` | The invite page. Normalises the code (CONTRACT §1). **With inviter details on** (step 6) it calls `GET /v1/referrals/:code` (§3) and shows the inviter's first name and photo (or the partner name), the code as `ONSET-XXXXXXXX` with a Copy button, **Open in the app** (`onset://i/<code>`), the store buttons, or a clear message for `NOT_FOUND`, `USED_UP`, `EXPIRED`, `REVOKED`, `PAUSED` (with the admin's paused message) and API failure. **Otherwise**, and whenever the API answers 429, it makes no claim about the code: a neutral page with the code in large type (only a format that can exist: 4–24 letters and digits), Copy, Open in the app and the store buttons, no inviter details. Arabic first; `?lang=en` or an English `Accept-Language` gives English. |
| `GET` / `POST /reset-password` | Retired: a static page that sends people to the code reset in the app. [Password reset page](#password-reset-page-retired). |
| `GET /.well-known/apple-app-site-association` | iOS Universal Links: `LY8LHRDJ97.app.on-set`, path `/i/*`. |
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
     handle the `/i/[code]` route in the app (same as `onset://i/<code>`), then ship a build.
     (Not done here; it's the mobile repo.)
   - Apple caches the file through its CDN; after the first deploy, check
     `https://app-site-association.cdn-apple.com/a/v1/on-set.app`.
4. **Android** (package `app.onset`, from `ecc-mobile/app.json`):
   - Get the **SHA-256 certificate fingerprint** of the app signing key: Play Console → App
     integrity → App signing key certificate (add the upload key's too if builds installed
     outside Play should open links). Put them, comma-separated, in `ANDROID_CERT_SHA256` in
     `infra/workers/invite-links/wrangler.jsonc`. Not a secret.
   - In `ecc-mobile`, add an `intentFilters` entry under `expo.android` with `autoVerify: true`,
     scheme `https`, host `on-set.app`, and a `data` entry `pathPrefix: "/i/"`; handle it in
     the app and ship a build.
5. **Store URLs.** None is in the repos yet, so both buttons are hidden. Set in
   `wrangler.jsonc`:
   - `APP_STORE_URL`: `https://apps.apple.com/app/id<App Store Connect Apple ID>` once the app is
     public on the App Store (TestFlight links don't belong here).
   - `PLAY_STORE_URL`: `https://play.google.com/store/apps/details?id=app.onset` once the app is
     published on Google Play.
6. **Inviter details on the page** (optional). The API allows 10 invalid code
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
curl -sI 'https://on-set.app/reset-password?lang=en'   # 200, no-store
```

## Tests

```sh
cd infra/workers/invite-links && node --test
```

No dependencies (`node:test`, Node 22). They cover normalisation, every state in both languages,
the neutral page (no secret, public API host, no visitor IP, a 429), HTML escaping, the CSP
nonce, IP forwarding, both `.well-known` files and the 404s; and for `/reset-password`
(`test/reset.test.js`) the static page in both languages, its headers and CSP hash, and that it
never shows a form or a token and never calls the API. The backend's
`pnpm lint`, `pnpm typecheck` and Jest don't look at `infra/`.

## Password reset page (retired)

Since UX phase B1 (`docs/ux-phase/B1-sign-in.md`) "Forgot password" emails a 6-digit code that
is entered in the app; no new reset links are sent. A link emailed before the change still works
in the app until it expires (60 minutes after it was sent, `POST /v1/auth/password/reset`
`{ token, password }`), but the web page no longer takes it:

| Request | Answer |
|---|---|
| `GET` / `HEAD /reset-password` (with or without `?token=`, the token is ignored) | 200, a short page in Arabic (or English with `?lang=en` / an English `Accept-Language`): reset the password in the app with the emailed code, update the app if it doesn't ask for one, and **Open in the app** (`onset://`). |
| `POST /reset-password` (a form opened before the change) | 410, the same page. The body is not read. |
| Any other method | 405 |

No form, no script, no API call. Every response is `Cache-Control: no-store`, `Referrer-Policy:
no-referrer`, `X-Robots-Tag: noindex, nofollow`, `X-Frame-Options: DENY`,
`X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; style-src
'sha256-…'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`. The route
`on-set.app/reset-password*` stays in `wrangler.jsonc` so old links land on this page, and
`observability.redact_query_string` stays on so Workers Logs never hold an old `?token=`.

`/reset-password` is no longer in `apple-app-site-association`: the app needs no route for it.
iOS refreshes the file from Apple's CDN on its own schedule, so a device may keep opening the
path in an old build for a while. `assetlinks.json` is domain-wide and unchanged; an Android
build's intent filter decides whether it still opens the path.
