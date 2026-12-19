/**
 * Deploy-time purge of the stored self-tape objects in R2 (self-tape removed,
 * docs/round-4/SIMPLIFICATION.md).
 *
 * deploy.yml runs it as the `purge-tape-objects` Cloud Run job, from the
 * release image, BEFORE the migrate job drops the TapeRequest table:
 *
 *   node dist/ops/purge-tape-objects.js             # delete
 *   node dist/ops/purge-tape-objects.js --dry-run   # count, delete nothing
 *
 * Locally: `pnpm data:purge-tape-objects --dry-run`.
 *
 * Where the keys come from:
 *   1. The TapeRequest table is the source: every videoKey and thumbKey still
 *      set. The posters sit under talent/<id>/thumb/, the prefix the gallery
 *      thumbnails share, so the table is the only way to tell them apart.
 *   2. A listing of talent/ for keys with the tape segment
 *      (talent/<talentId>/tape/...) is the backstop: an upload whose request
 *      was never submitted has no row. Once the table is gone (a re-run after
 *      the migrate job) the listing is all that is left, and it is enough.
 * A key a MediaAsset still points at (url or thumbUrl) is never deleted.
 *
 * Idempotent: deleting a key that is already gone succeeds in R2, so a second
 * run deletes nothing new and exits 0. It logs counts only: no keys, no
 * object contents. Any failed delete, or a failed listing or query, exits
 * non-zero, so the deploy stops before the migrate job drops the table.
 */
import { parseArgs } from "node:util";

import {
  DeleteObjectCommand,
  ListObjectsV2Command,
  type ListObjectsV2CommandOutput,
  S3Client,
} from "@aws-sdk/client-s3";
import { PrismaClient } from "@prisma/client";

import { r2EndpointFor } from "../config/env.schema";

/** The key segment self-tape uploads were stored under. */
export const TAPE_KEY_SEGMENT = "tape";

/** talent/<talentId>/tape/<file>: the only shape a tape upload ever had. */
export const TAPE_KEY_RE = new RegExp(
  `^talent/[^/]+/${TAPE_KEY_SEGMENT}/[^/]+$`,
);

/** Everything a talent uploads lives under this prefix. */
export const LIST_PREFIX = "talent/";

export const TABLE_PAGE_SIZE = 500;
const DELETE_CONCURRENCY = 8;

export interface TapeKeyRow {
  id: string;
  videoKey: string | null;
  thumbKey: string | null;
}

/** The database side, as small as the purge needs; stubbed in the spec. */
export interface TapeKeySource {
  /** False once the migrate job has dropped the table. */
  tableExists(): Promise<boolean>;
  /** Rows with a key still set, ordered by id, strictly after `afterId`. */
  keysPage(afterId: string, limit: number): Promise<TapeKeyRow[]>;
  /** The subset of `keys` a MediaAsset url or thumbUrl still points at. */
  referencedKeys(keys: readonly string[]): Promise<Set<string>>;
}

/** The R2 side: the S3 client, or a stub with the same `send`. */
export type ObjectStore = Pick<S3Client, "send">;

export interface PurgeOptions {
  store: ObjectStore;
  source: TapeKeySource;
  bucket: string;
  dryRun?: boolean;
  log?: (line: string) => void;
}

export interface PurgeReport {
  tableFound: boolean;
  tableRows: number;
  tableKeys: number;
  listedObjects: number;
  listedTapeKeys: number;
  keptReferenced: number;
  deleted: number;
  failed: number;
  dryRun: boolean;
}

export async function purgeTapeObjects(
  opts: PurgeOptions,
): Promise<PurgeReport> {
  const { store, source, bucket } = opts;
  const dryRun = opts.dryRun ?? false;
  const log = opts.log ?? (() => undefined);
  const report: PurgeReport = {
    tableFound: false,
    tableRows: 0,
    tableKeys: 0,
    listedObjects: 0,
    listedTapeKeys: 0,
    keptReferenced: 0,
    deleted: 0,
    failed: 0,
    dryRun,
  };
  // Keys already handled in this run, so the listing does not count them twice.
  const seen = new Set<string>();

  const purge = async (candidates: readonly string[]): Promise<void> => {
    const fresh = [...new Set(candidates)].filter((k) => !seen.has(k));
    if (fresh.length === 0) return;
    for (const k of fresh) seen.add(k);
    const referenced = await source.referencedKeys(fresh);
    report.keptReferenced += referenced.size;
    const doomed = fresh.filter((k) => !referenced.has(k));
    if (dryRun) {
      report.deleted += doomed.length;
      return;
    }
    const failed = await deleteAll(store, bucket, doomed);
    report.failed += failed;
    report.deleted += doomed.length - failed;
  };

  // 1. The table: the source of the keys.
  report.tableFound = await source.tableExists();
  if (report.tableFound) {
    let after = "";
    for (;;) {
      const rows = await source.keysPage(after, TABLE_PAGE_SIZE);
      if (rows.length === 0) break;
      report.tableRows += rows.length;
      const keys = rows
        .flatMap((r) => [r.videoKey, r.thumbKey])
        .filter((k): k is string => typeof k === "string" && k.length > 0);
      report.tableKeys += keys.length;
      await purge(keys);
      after = rows[rows.length - 1].id;
      if (rows.length < TABLE_PAGE_SIZE) break;
    }
  }
  log(
    report.tableFound
      ? `table: ${report.tableRows} rows, ${report.tableKeys} keys`
      : "table: TapeRequest is gone, listing only",
  );

  // 2. The listing: tape-segment keys the table did not name.
  let token: string | undefined;
  do {
    const page: ListObjectsV2CommandOutput = await store.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: LIST_PREFIX,
        ContinuationToken: token,
      }),
    );
    const keys = (page.Contents ?? [])
      .map((o) => o.Key)
      .filter((k): k is string => typeof k === "string");
    report.listedObjects += keys.length;
    const tapeKeys = keys.filter((k) => TAPE_KEY_RE.test(k) && !seen.has(k));
    report.listedTapeKeys += tapeKeys.length;
    await purge(tapeKeys);
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  log(
    `listing: ${report.listedObjects} objects under ${LIST_PREFIX}, ` +
      `${report.listedTapeKeys} more tape keys`,
  );

  log(
    `${dryRun ? "would delete" : "deleted"} ${report.deleted}, ` +
      `kept ${report.keptReferenced} still used by a media asset, ` +
      `failed ${report.failed}`,
  );
  return report;
}

/** Deletes `keys` a few at a time; resolves to the number that failed. */
async function deleteAll(
  store: ObjectStore,
  bucket: string,
  keys: readonly string[],
): Promise<number> {
  let failed = 0;
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < keys.length) {
      const key = keys[next++];
      try {
        await store.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
      } catch {
        // Counted, not logged: the key names a talent.
        failed += 1;
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(DELETE_CONCURRENCY, keys.length) }, worker),
  );
  return failed;
}

/**
 * The real database side. Raw SQL on purpose: the generated client no longer
 * knows TapeRequest, and the query has to answer "gone" after the drop.
 */
export function prismaTapeKeySource(
  prisma: Pick<PrismaClient, "$queryRaw">,
): TapeKeySource {
  return {
    async tableExists() {
      const rows = await prisma.$queryRaw<{ found: boolean }[]>`
        SELECT to_regclass('"TapeRequest"') IS NOT NULL AS found`;
      return rows[0]?.found === true;
    },
    keysPage(afterId, limit) {
      return prisma.$queryRaw<TapeKeyRow[]>`
        SELECT "id", "videoKey", "thumbKey"
        FROM "TapeRequest"
        WHERE "id" > ${afterId}
          AND ("videoKey" IS NOT NULL OR "thumbKey" IS NOT NULL)
        ORDER BY "id"
        LIMIT ${limit}`;
    },
    async referencedKeys(keys) {
      if (keys.length === 0) return new Set();
      // MediaAsset stores public URLs (<base>/<key>); match on the key suffix
      // so a change of public base URL cannot hide a reference.
      const rows = await prisma.$queryRaw<{ key: string }[]>`
        SELECT k AS key
        FROM unnest(${[...keys]}::text[]) AS k
        WHERE EXISTS (
          SELECT 1 FROM "MediaAsset" m
          WHERE right(m."url", length(k) + 1) = '/' || k
             OR right(m."thumbUrl", length(k) + 1) = '/' || k
        )`;
      return new Set(rows.map((r) => r.key));
    },
  };
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

/**
 * One run, as the job: the exit code it should end with. Non-zero when a
 * delete failed or the listing or a query threw.
 */
export async function runPurge(opts: PurgeOptions): Promise<number> {
  const log = opts.log ?? (() => undefined);
  try {
    const report = await purgeTapeObjects(opts);
    if (report.failed > 0) {
      log(`${report.failed} deletes failed; failing the job`);
      return 1;
    }
    return 0;
  } catch (err) {
    log(`failed: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: { "dry-run": { type: "boolean", default: false } },
    strict: true,
  });
  const accountId = requireEnv("R2_ACCOUNT_ID");
  const store = new S3Client({
    region: "auto",
    endpoint: process.env.R2_ENDPOINT || r2EndpointFor(accountId),
    credentials: {
      accessKeyId: requireEnv("R2_ACCESS_KEY_ID"),
      secretAccessKey: requireEnv("R2_SECRET_ACCESS_KEY"),
    },
  });
  const bucket = requireEnv("R2_BUCKET");
  requireEnv("DATABASE_URL");

  const prisma = new PrismaClient();
  try {
    return await runPurge({
      store,
      source: prismaTapeKeySource(prisma),
      bucket,
      dryRun: values["dry-run"] ?? false,
      log,
    });
  } finally {
    await prisma.$disconnect();
    store.destroy();
  }
}

function log(line: string): void {
  // eslint-disable-next-line no-console
  console.log(`[purge-tape-objects] ${line}`);
}

if (require.main === module) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (err: unknown) => {
      log(`failed: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    },
  );
}
