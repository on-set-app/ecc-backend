# Simplification

The owner is taking features out to keep the product small. Each removal below
lists what went, what stays one release for builds already on phones, and how to
deploy it.

## Removed: self-tape

Self-tape is gone with all its data: the tape module and its retention cron,
`TapeRequest`, `Application.hasTape`, `ClientLink.includeTapes`, the four
`TAPE_*` notification types and every place that touched them (applicant
ordering, booking accept, project close, the block cascade, account closure,
the hub, the notification and chat listeners, the client-link page). The mobile
app removes its tape screens in the same release; old notifications and deep
links to tape routes open Applications.

### Removed routes

All of them now answer the router's `404 HTTP_404`.

| Method | Path |
|---|---|
| `POST` | `/v1/applications/:id/tape-requests` |
| `GET` | `/v1/applications/:id/tape-requests` |
| `GET` | `/v1/tape-requests/me` |
| `POST` | `/v1/tape-requests/:id/submit` |
| `POST` | `/v1/tape-requests/:id/decline` |
| `POST` | `/v1/tape-requests/:id/cancel` |
| `POST` | `/v1/tape-requests/:id/watched` |
| `POST` | `/v1/internal/cron/tape-retention` (Cloud Scheduler only) |

### Kept one release as constants

Builds already on phones still read these, so they stay on the wire, marked
`@deprecated Self-tape removed (simplification)`, and go next release.

| Field | Always | Where |
|---|---|---|
| `ApplicationView.hasTape` | `false` | every application read |
| `RoleStats.withTape` | `0` | `GET /v1/projects/me/stats`, `GET /v1/projects/:id/stats` |
| `HubCounters.tapesRequested` | `0` | `GET /v1/talents/me/hub` |
| `ClientLinkView.includeTapes` | `false` | client-link create, list and read |

Inputs:

- `includeTapes` on `POST /v1/projects/:projectId/client-links` is accepted and
  ignored, so an old build that sends it is not refused.
- `purpose: "TAPE"` on `POST /v1/media/upload-url` is now `400
  VALIDATION_FAILED`. This is the one request that changes answer: it would
  only put new tape objects in R2 after the purge. `publicUrl` is now always
  present on that response (it was absent only for a tape).

`test/integration/tape-removed.spec.ts` pins the 404s, the 400, the constants
(parsed with the old builds' own schemas) and the dropped schema.

### Removed codes and types

- Error codes: `TAPE_REQUEST_NOT_ALLOWED`, `TAPE_REQUEST_EXISTS`,
  `TAPE_REQUEST_INVALID_TRANSITION`, `TAPE_TOO_LONG`. Only the removed routes
  returned them.
- Notification types: `TAPE_REQUESTED`, `TAPE_SUBMITTED`, `TAPE_DECLINED`,
  `TAPE_CANCELLED`. Their rows are deleted.
- Domain events: `tape_request.created`, `.submitted`, `.declined`,
  `.cancelled`.

### Data

Migration `20261218120000_remove_self_tape`, in this order:

1. Chat threads whose latest line is a tape narration get `lastMessageAt`
   recomputed from their remaining messages.
2. The tape narration lines (`Message` with `kind = 'SYSTEM'` and
   `systemEventType` `tape_request.*`) are **deleted**, not kept with a neutral
   fallback: nothing renders them any more and they point at requests that no
   longer exist. Unread counts are derived from message times, so they shrink
   with the rows.
3. The `TAPE_*` notification rows are deleted, then `NotificationType` is
   recreated without the four values.
4. `TapeRequest` and `TapeRequestStatus` are dropped, then
   `Application.hasTape` with its index, then `ClientLink.includeTapes`.

Unlike the Calendar removal (its table was kept one release), the table goes
in the same release as the code, as the owner asked. The cost is the window
below.

### Stored objects in R2

Tapes and their posters live in the media bucket (`on-set-media-prod`):
videos under `talent/<id>/tape/`, posters under `talent/<id>/thumb/`, which
gallery thumbnails share. Only `TapeRequest` says which posters were tapes', so
the objects must go before the table.

`src/ops/purge-tape-objects.ts` does that, as the `purge-tape-objects` Cloud
Run job that `deploy.yml` runs from the release image right before the migrate
job, with the API's bucket, database URL and R2 credentials:

- Keys come from the table first (every `videoKey` and `thumbKey` still set),
  then from a listing of `talent/` for keys with the `tape` segment, which
  catches uploads that were never submitted.
- A key that a `MediaAsset` URL still points at is never deleted.
- Once the table is gone it lists only, so a re-run after the migration still
  works. Deleting an object that is already gone succeeds, so it is safe to
  run again.
- It logs counts, never keys or contents. Any failed delete exits non-zero and
  the deploy stops before the migration; fix the cause and re-run the deploy.
- Dry run: `node dist/ops/purge-tape-objects.js --dry-run` (or
  `pnpm data:purge-tape-objects --dry-run` locally).

### Deploy order

1. **Deploy** (push to `main`). `deploy.yml` builds the image, runs
   `purge-tape-objects`, runs `migrate`, then rolls out the new revision.
2. **Re-run the purge at least 10 minutes after traffic moved**:
   `gcloud run jobs execute purge-tape-objects --region europe-west3 --wait`.
   The previous revision serves until the switch and can still hand out a
   tape upload URL, valid 10 minutes; the re-run (listing only now) removes
   anything uploaded that way.
3. **Then `tofu apply`** (docs/infra.md). It removes the `cron-tape-retention`
   scheduler job and the `/tape/` clause of the media WAF rule (the
   `/private/` clause stays). The WAF change must not go out before steps 1
   and 2: until the objects are gone, that clause is what keeps them off
   `media.on-set.app`.

The scheduler job fires at 04:00 UTC. From the deploy until `tofu apply`, it
calls a route that no longer exists, gets a 404 and sets off the cron-failed
alert. If `tofu apply` will not run before 04:00 UTC, pause the job when the
deploy starts: `gcloud scheduler jobs pause cron-tape-retention --location
europe-west3`. Pausing it is harmless: the new build has no handler and the old
build's sweep is no longer needed. `tofu apply` deletes it either way.

### Deploy window

- Between the migrate job and the traffic switch, the previous revision is
  still serving, and its database client still selects the dropped columns.
  Most requests that read applications or client links fail for that minute
  or two. Keeping the columns one more release would avoid it; the owner chose
  to drop them now.
- A poster uploaded through the previous revision between the purge job and
  the migration cannot be told apart from a gallery thumbnail once the table
  is gone, and stays in the bucket. Its video is caught by the re-run in step
  2.
- Recreating `NotificationType` rewrites the `Notification` table under an
  exclusive lock. The migration sets `lock_timeout = '5s'`, so a busy table
  fails the deploy fast rather than stalling requests.

### Next release

Done:
- The purge step is out of `deploy.yml` (#62, 2026-12-22). Every deploy since the drop on
  2026-12-19 ran it and found the table gone, and a failed run (R2 or the database, not the
  release) was stopping deploys before their migration.
- `src/ops/purge-tape-objects.ts`, its spec, the `data:purge-tape-objects` script and the
  purge-query tests in `test/integration/tape-removed.spec.ts` are removed.

Kept on purpose, for the app builds already on phones:
- The constant response fields (`Application.hasTape` false, `RoleStats.withTape` 0,
  `HubCounters.tapesRequested` 0, `ClientLinkView.includeTapes` false) and `includeTapes`
  accepted and ignored on client-link create (the current app still sends
  `includeTapes: false`). Remove them only once the minimum app version leaves out every
  build that reads or sends them, with their checks in `tape-removed.spec.ts` and
  `client-links.spec.ts`.
- The refusals that keep self-tape out: a TAPE upload presign is 400, the old tape routes
  are 404, and `tape-retention` on the internal cron is 404.

Outside the code, for the owner to check or remove (nothing here is done by a deploy):
- The `purge-tape-objects` Cloud Run job resource.
- The `cron-tape-retention` scheduler job and the `/tape/` clause of the media WAF rule,
  which `tofu apply` removes (docs/infra.md); check that it was applied.
- R2: the videos under `talent/*/tape/` were purged by the job. Posters uploaded for tapes
  sit under `talent/*/thumb/` and cannot be told apart from gallery thumbnails now the table
  is gone, so they stay.
