# Backup and restore

Two stores hold everything: Postgres (all records) and the R2 bucket
(photos, showreels, identity documents). Nothing else is state.

## Postgres

- **Render Postgres** keeps daily snapshots with point-in-time recovery on
  paid plans; that is the first line. It is not ours to inspect, so we also
  keep our own copies.
- **Daily logical dump to R2**: a Render cron job (`onset-db-dump`, plan
  free) runs once a day:

  ```sh
  pg_dump "$DATABASE_URL" --format=custom --no-owner \
    | aws s3 cp - "s3://$R2_BUCKET/backups/postgres/$(date -u +%F).dump" \
        --endpoint-url "https://$R2_ACCOUNT_ID.r2.cloudflarestorage.com"
  ```

  Keep 30 daily dumps (R2 lifecycle rule on the `backups/` prefix).
- **Restore** (rehearse once before launch, then quarterly):

  ```sh
  aws s3 cp "s3://$R2_BUCKET/backups/postgres/2026-09-16.dump" ./restore.dump --endpoint-url …
  createdb onset_restore
  pg_restore --no-owner --dbname onset_restore ./restore.dump
  # point a scratch API at onset_restore, log in, open a project, open a profile
  ```

  A restore is only proven when a scratch API boots against it and serves a
  profile with images.

## R2 bucket

- Turn on **object versioning** on the bucket; an accidental delete or an
  overwrite keeps the previous version for 30 days (lifecycle rule).
- Media rows in Postgres store keys, not bytes, so a database restore plus
  the versioned bucket is a complete restore.
- Identity documents live under `verification/…` and are deleted by the
  retention cron; versioning keeps them for the lifecycle window only —
  set that window to match the retention policy agreed with the lawyer (D4).

## What to check after any restore

1. `GET /v1/health/ready` is 200.
2. An admin can sign in and open the three moderation queues.
3. A talent profile renders its primary photo; an admin opens an identity
   document through a signed URL.
4. `SELECT count(*) FROM "User"` matches the pre-incident number from Sentry
   or the last dump's row count.
