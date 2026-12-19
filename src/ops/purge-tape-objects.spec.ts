import {
  DeleteObjectCommand,
  ListObjectsV2Command,
  type ListObjectsV2CommandOutput,
} from "@aws-sdk/client-s3";

import {
  type ObjectStore,
  purgeTapeObjects,
  runPurge,
  TABLE_PAGE_SIZE,
  type TapeKeyRow,
  type TapeKeySource,
} from "./purge-tape-objects";

const BUCKET = "on-set-media-test";

/**
 * A stubbed R2: a set of keys, listed `pageSize` at a time with continuation
 * tokens, deleted one by one. `failOn` keys make DeleteObject throw.
 */
class FakeBucket {
  readonly keys: Set<string>;
  readonly deletes: string[] = [];
  readonly listCalls: (string | undefined)[] = [];

  constructor(
    keys: string[],
    private readonly pageSize = 1000,
    private readonly failOn = new Set<string>(),
  ) {
    this.keys = new Set(keys);
  }

  readonly store: ObjectStore = {
    send: jest.fn(async (command: unknown) => {
      if (command instanceof ListObjectsV2Command) {
        const { Bucket, Prefix, ContinuationToken } = command.input;
        expect(Bucket).toBe(BUCKET);
        this.listCalls.push(ContinuationToken);
        const all = [...this.keys]
          .filter((k) => k.startsWith(Prefix ?? ""))
          .sort();
        // Like S3, the token resumes after the last key returned, so keys
        // deleted between pages do not shift the next page.
        const rest = ContinuationToken
          ? all.filter((k) => k > ContinuationToken)
          : all;
        const slice = rest.slice(0, this.pageSize);
        const more = rest.length > this.pageSize;
        const out: Partial<ListObjectsV2CommandOutput> = {
          Contents: slice.map((Key) => ({ Key })),
          IsTruncated: more,
          NextContinuationToken: more ? slice[slice.length - 1] : undefined,
        };
        return out;
      }
      if (command instanceof DeleteObjectCommand) {
        const { Bucket, Key } = command.input;
        expect(Bucket).toBe(BUCKET);
        if (this.failOn.has(Key as string)) throw new Error("InternalError");
        this.deletes.push(Key as string);
        // Like R2: deleting a key that is already gone succeeds.
        this.keys.delete(Key as string);
        return {};
      }
      throw new Error("unexpected command");
    }) as unknown as ObjectStore["send"],
  };
}

/** A stubbed TapeRequest table, paged like the real keyset query. */
function fakeSource(
  rows: TapeKeyRow[] | null,
  referenced: string[] = [],
): TapeKeySource & { pages: string[] } {
  const pages: string[] = [];
  return {
    pages,
    tableExists: jest.fn(async () => rows !== null),
    keysPage: jest.fn(async (afterId: string, limit: number) => {
      if (rows === null)
        throw new Error('relation "TapeRequest" does not exist');
      pages.push(afterId);
      return [...rows]
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .filter((r) => r.id > afterId && (r.videoKey || r.thumbKey))
        .slice(0, limit);
    }),
    referencedKeys: jest.fn(
      async (keys: readonly string[]) =>
        new Set(keys.filter((k) => referenced.includes(k))),
    ),
  };
}

const video = (t: string, n: number) => `talent/${t}/tape/${n}.mp4`;
const poster = (t: string, n: number) => `talent/${t}/thumb/p${n}.jpg`;

describe("purgeTapeObjects", () => {
  it("deletes every key the table names, then the tape keys only the listing finds", async () => {
    const gallery = [
      "talent/t1/photo/a.jpg",
      "talent/t1/thumb/a-thumb.jpg",
      "talent/t2/video/reel.mp4",
      "producer/p1/logo/x.png",
    ];
    const bucket = new FakeBucket([
      ...gallery,
      video("t1", 1),
      poster("t1", 1),
      video("t2", 2),
      video("t3", 9), // uploaded, never submitted: no row
    ]);
    const source = fakeSource([
      { id: "a", videoKey: video("t1", 1), thumbKey: poster("t1", 1) },
      { id: "b", videoKey: video("t2", 2), thumbKey: null },
      { id: "c", videoKey: null, thumbKey: null }, // already swept by retention
    ]);
    const lines: string[] = [];

    const report = await purgeTapeObjects({
      store: bucket.store,
      source,
      bucket: BUCKET,
      log: (l) => lines.push(l),
    });

    expect(bucket.deletes.slice(0, 3).sort()).toEqual(
      [poster("t1", 1), video("t1", 1), video("t2", 2)].sort(),
    );
    expect(bucket.deletes[3]).toBe(video("t3", 9));
    expect([...bucket.keys].sort()).toEqual([...gallery].sort());
    expect(report).toEqual({
      tableFound: true,
      tableRows: 2,
      tableKeys: 3,
      listedObjects: 4, // talent/ only, after the table keys went
      listedTapeKeys: 1,
      keptReferenced: 0,
      deleted: 4,
      failed: 0,
      dryRun: false,
    });
    // Counts only: no key, no talent id in the log.
    expect(lines.join("\n")).not.toMatch(/talent\/t\d|\.mp4|\.jpg/);
  });

  it("pages through the table by id and through the listing by continuation token", async () => {
    const rows: TapeKeyRow[] = Array.from(
      { length: TABLE_PAGE_SIZE + 3 },
      (_, i) => ({
        id: `r${String(i).padStart(5, "0")}`,
        videoKey: video(`t${i}`, i),
        thumbKey: null,
      }),
    );
    const strays = Array.from({ length: 7 }, (_, i) => video("s", 1000 + i));
    const others = Array.from(
      { length: 5 },
      (_, i) => `talent/o/photo/${i}.jpg`,
    );
    const bucket = new FakeBucket(
      [...rows.map((r) => r.videoKey as string), ...strays, ...others],
      4,
    );
    const source = fakeSource(rows);

    const report = await purgeTapeObjects({
      store: bucket.store,
      source,
      bucket: BUCKET,
    });

    expect(source.pages).toEqual(["", rows[TABLE_PAGE_SIZE - 1].id]);
    expect(report.tableRows).toBe(TABLE_PAGE_SIZE + 3);
    // 12 objects left after the table keys, 4 per page: three list calls,
    // each after the first resuming from the token the last one gave.
    expect(bucket.listCalls).toEqual([undefined, others[3], strays[2]]);
    expect(report.listedTapeKeys).toBe(7);
    expect(report.deleted).toBe(TABLE_PAGE_SIZE + 3 + 7);
    expect([...bucket.keys].sort()).toEqual([...others].sort());
  });

  it("falls back to the listing once the table is gone", async () => {
    const bucket = new FakeBucket([
      video("t1", 1),
      video("t2", 2),
      poster("t1", 1), // a poster cannot be told apart without the table
      "talent/t1/photo/a.jpg",
    ]);
    const source = fakeSource(null);
    const lines: string[] = [];

    const report = await purgeTapeObjects({
      store: bucket.store,
      source,
      bucket: BUCKET,
      log: (l) => lines.push(l),
    });

    expect(source.keysPage).not.toHaveBeenCalled();
    expect(report.tableFound).toBe(false);
    expect(report.deleted).toBe(2);
    expect([...bucket.keys].sort()).toEqual(
      [poster("t1", 1), "talent/t1/photo/a.jpg"].sort(),
    );
    expect(lines[0]).toMatch(/gone, listing only/);
  });

  it("keeps a key a media asset still points at", async () => {
    const bucket = new FakeBucket([video("t1", 1), poster("t1", 1)]);
    const source = fakeSource(
      [{ id: "a", videoKey: video("t1", 1), thumbKey: poster("t1", 1) }],
      [poster("t1", 1)],
    );

    const report = await purgeTapeObjects({
      store: bucket.store,
      source,
      bucket: BUCKET,
    });

    expect(bucket.deletes).toEqual([video("t1", 1)]);
    expect(report.keptReferenced).toBe(1);
    expect(bucket.keys.has(poster("t1", 1))).toBe(true);
  });

  it("deletes nothing on a dry run, and counts what it would delete", async () => {
    const bucket = new FakeBucket([video("t1", 1), video("t9", 9)]);
    const source = fakeSource([
      { id: "a", videoKey: video("t1", 1), thumbKey: null },
    ]);

    const report = await purgeTapeObjects({
      store: bucket.store,
      source,
      bucket: BUCKET,
      dryRun: true,
    });

    expect(bucket.deletes).toEqual([]);
    expect(report).toMatchObject({ deleted: 2, dryRun: true, failed: 0 });
  });

  it("is idempotent: a second run finds nothing new and still succeeds", async () => {
    const bucket = new FakeBucket([
      video("t1", 1),
      video("t2", 2),
      "talent/t1/photo/a.jpg",
    ]);
    const source = fakeSource([
      { id: "a", videoKey: video("t1", 1), thumbKey: null },
    ]);

    expect(
      await runPurge({ store: bucket.store, source, bucket: BUCKET }),
    ).toBe(0);
    const again = await purgeTapeObjects({
      store: bucket.store,
      source,
      bucket: BUCKET,
    });

    expect(again.listedTapeKeys).toBe(0);
    expect(again.failed).toBe(0);
    expect([...bucket.keys]).toEqual(["talent/t1/photo/a.jpg"]);
  });
});

describe("runPurge", () => {
  it("exits non-zero when a delete fails, after trying every other key", async () => {
    const bucket = new FakeBucket(
      [video("t1", 1), video("t2", 2), video("t3", 3)],
      1000,
      new Set([video("t2", 2)]),
    );
    const source = fakeSource([
      { id: "a", videoKey: video("t1", 1), thumbKey: null },
      { id: "b", videoKey: video("t2", 2), thumbKey: null },
    ]);
    const lines: string[] = [];

    const code = await runPurge({
      store: bucket.store,
      source,
      bucket: BUCKET,
      log: (l) => lines.push(l),
    });

    expect(code).toBe(1);
    expect([...bucket.keys]).toEqual([video("t2", 2)]);
    expect(lines.join("\n")).toMatch(/failed 1/);
    expect(lines.join("\n")).not.toContain("t2");
  });

  it("exits non-zero when the listing fails", async () => {
    const store: ObjectStore = {
      send: jest.fn(async () => {
        throw new Error("AccessDenied");
      }) as unknown as ObjectStore["send"],
    };

    const code = await runPurge({
      store,
      source: fakeSource(null),
      bucket: BUCKET,
    });

    expect(code).toBe(1);
  });

  it("exits zero when everything went", async () => {
    const bucket = new FakeBucket([video("t1", 1)]);

    const code = await runPurge({
      store: bucket.store,
      source: fakeSource([
        { id: "a", videoKey: video("t1", 1), thumbKey: null },
      ]),
      bucket: BUCKET,
    });

    expect(code).toBe(0);
    expect(bucket.keys.size).toBe(0);
  });
});
