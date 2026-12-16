# Invite links: `https://on-set.app/i/<CODE>`

The Worker `on-set-invite-links` (`infra/workers/invite-links/`) serves three things on the apex
`on-set.app`:

| Path | What |
|---|---|
| `GET /i/:code` | The invite page. Normalises the code (CONTRACT §1), calls `GET /v1/referrals/:code` (§3) and shows the inviter's first name and photo (or the partner name), the code as `ONSET-XXXXXXXX` with a Copy button, **Open in the app** (`onset://i/<code>`), the store buttons, or a clear message for `NOT_FOUND`, `USED_UP`, `EXPIRED`, `REVOKED`, `PAUSED` (with the admin's paused message), too many tries (429) and API failure. Arabic first; `?lang=en` or an English `Accept-Language` gives English. |
| `GET /.well-known/apple-app-site-association` | iOS Universal Links: `LY8LHRDJ97.app.on-set`, paths `/i/*`. |
| `GET /.well-known/assetlinks.json` | Android App Links for `app.onset`. `[]` until a fingerprint is set. |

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
   Worker only takes `/i/*` and the two `.well-known` files.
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
     scheme `https`, host `on-set.app`, `pathPrefix: "/i/"`, and ship a build.
5. **Store URLs.** None is in the repos yet, so both buttons are hidden. Set in
   `wrangler.jsonc`:
   - `APP_STORE_URL`: `https://apps.apple.com/app/id<App Store Connect Apple ID>` once the app is
     public on the App Store (TestFlight links don't belong here).
   - `PLAY_STORE_URL`: `https://play.google.com/store/apps/details?id=app.onset` once the app is
     published on Google Play.
6. **The visitor's IP** (recommended before the referral switch is turned on). The API allows
   10 invalid code lookups per IP per hour. Without help, every page visitor looks like the same
   Cloudflare address to the API, so a handful of bad links could put every invite page into
   the "Too many tries" state for an hour. The Worker passes the real IP the same way the API
   proxy does (`x-onset-client-ip` + `x-onset-proxy-secret`), once it has the secret:
   ```sh
   cd infra/workers/invite-links
   printf %s "$PROXY" | npx wrangler@4.153.0 secret put PROXY_SECRET   # same value as proxy-shared-secret
   ```
   This works because `deploy.yml` points `API_ORIGIN` at the Cloud Run URL (`API_RUN_URL`);
   the API proxy at `api.on-set.app` drops these two headers from anyone who calls it. Without
   the secret the page still works, with the shared limit.
7. **Merge to `main`.** `deploy.yml`'s `links` job runs the Worker tests, deploys the Worker when
   `infra/workers/invite-links/**` changed (or on a manual run) and checks that
   `https://on-set.app/.well-known/apple-app-site-association` answers. That check fails until
   step 1 is done.

## Checking it by hand

```sh
curl -sI https://on-set.app/.well-known/apple-app-site-association   # 200, application/json
curl -s  https://on-set.app/.well-known/assetlinks.json
curl -s  'https://on-set.app/i/onset-7kq4m2xa?lang=en' | head -40
```

## Tests

```sh
cd infra/workers/invite-links && node --test
```

No dependencies (`node:test`, Node 22). They cover normalisation, every state in both languages,
HTML escaping, the CSP nonce, IP forwarding, both `.well-known` files and the 404s. The backend's
`pnpm lint`, `pnpm typecheck` and Jest don't look at `infra/`.
