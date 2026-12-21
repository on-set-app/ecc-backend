import type { Prisma } from "@prisma/client";

import {
  parseSectionsSavedAt,
  readinessInputOf,
  sectionStamps,
  syncReadyTabs,
  type ReadinessMediaRow,
  type ReadinessProfileRow,
} from "./readiness";

// =============================================================================
// Talent profile phase (B4) — readiness inputs from database rows, and the
// stored readyTabs sync (lock first, write only on change).
// =============================================================================

const STAMP = "2026-12-19T10:00:00.000Z";

function row(
  overrides: Partial<ReadinessProfileRow> = {},
): ReadinessProfileRow {
  return {
    categories: ["ACTOR"],
    playingAgeMin: 20,
    playingAgeMax: 28,
    training: [{ title: "Acting workshop", place: null, year: 2024 }],
    sectionsSavedAt: {},
    clothingSize: null,
    shoeSizeEu: null,
    chestCm: null,
    waistCm: null,
    hipsCm: null,
    ...overrides,
  };
}

function media(
  kind: string,
  shotType: string | null,
  extra: Partial<ReadinessMediaRow> = {},
): ReadinessMediaRow {
  return { kind, shotType, isShowreel: false, deletedAt: null, ...extra };
}

describe("parseSectionsSavedAt", () => {
  it("keeps the known keys holding an ISO datetime", () => {
    expect(
      parseSectionsSavedAt({
        lookChanges: STAMP,
        recentBrands: "yesterday",
        notOpenTo: 42,
        somethingElse: STAMP,
      }),
    ).toEqual({ lookChanges: STAMP });
  });

  it("reads anything that is not an object as nothing saved", () => {
    expect(parseSectionsSavedAt(null)).toEqual({});
    expect(parseSectionsSavedAt([STAMP])).toEqual({});
    expect(parseSectionsSavedAt("x")).toEqual({});
  });
});

describe("sectionStamps", () => {
  it("stamps every carried key with one time", () => {
    const at = new Date(STAMP);
    expect(sectionStamps(["lookChanges", "notOpenTo"], at)).toEqual({
      lookChanges: STAMP,
      notOpenTo: STAMP,
    });
    expect(sectionStamps([], at)).toEqual({});
  });
});

describe("readinessInputOf", () => {
  it("counts live media only, by kind and shot type", () => {
    const deleted = { deletedAt: new Date(STAMP) };
    const input = readinessInputOf(
      row(),
      [
        media("IMAGE", "NATURAL"),
        media("IMAGE", "NATURAL"),
        media("IMAGE", "NATURAL", deleted),
        media("IMAGE", "DIGITALS"),
        media("IMAGE", "HEADSHOT"),
        media("VIDEO", "NATURAL"),
        media("VIDEO", null, { isShowreel: true, ...deleted }),
      ],
      0,
    );
    expect(input.naturalPhotoCount).toBe(2);
    expect(input.digitalsPhotoCount).toBe(1);
    expect(input.hasShowreel).toBe(false);
    expect(
      readinessInputOf(row(), [media("VIDEO", null, { isShowreel: true })], 0)
        .hasShowreel,
    ).toBe(true);
  });

  it("passes the credit count through and counts training entries", () => {
    const input = readinessInputOf(row(), [], 3);
    expect(input.creditCount).toBe(3);
    expect(input.trainingCount).toBe(1);
    expect(readinessInputOf(row({ training: [] }), [], 0).trainingCount).toBe(
      0,
    );
    // Bad stored JSON reads as no entries, as in the profile view.
    expect(
      readinessInputOf(row({ training: { not: "a list" } }), [], 0)
        .trainingCount,
    ).toBe(0);
  });

  it("normalises legacy categories and parses the section stamps", () => {
    const input = readinessInputOf(
      row({ categories: ["DANCER"], sectionsSavedAt: { notOpenTo: STAMP } }),
      [],
      0,
    );
    expect(input.categories).toEqual(["COMMERCIAL_TALENT"]);
    expect(input.sectionsSavedAt).toEqual({ notOpenTo: STAMP });
  });
});

describe("syncReadyTabs", () => {
  function makeTx(found: unknown) {
    const calls: string[] = [];
    const tx = {
      $queryRaw: jest.fn(async () => {
        calls.push("lock");
        return [];
      }),
      talentProfile: {
        findUnique: jest.fn(async () => {
          calls.push("read");
          return found;
        }),
        update: jest.fn(async () => {
          calls.push("write");
          return {};
        }),
      },
    };
    return { tx, calls };
  }

  const readyActor = {
    ...row(),
    readyTabs: [] as string[],
    mediaAssets: [media("VIDEO", null, { isShowreel: true })],
    _count: { externalCredits: 1, bookings: 0 },
  };

  it("locks the talent row before reading, then stores a changed value", async () => {
    const { tx, calls } = makeTx(readyActor);
    const tabs = await syncReadyTabs(
      tx as unknown as Prisma.TransactionClient,
      "t1",
    );
    expect(tabs).toEqual(["ACTING"]);
    expect(calls).toEqual(["lock", "read", "write"]);
    expect(tx.talentProfile.update).toHaveBeenCalledWith({
      where: { id: "t1" },
      data: { readyTabs: ["ACTING"] },
    });
  });

  it("counts On-Set credits like external ones", async () => {
    const { tx } = makeTx({
      ...readyActor,
      _count: { externalCredits: 0, bookings: 1 },
    });
    expect(
      await syncReadyTabs(tx as unknown as Prisma.TransactionClient, "t1"),
    ).toEqual(["ACTING"]);
  });

  it("does not write when the stored value already matches", async () => {
    const { tx, calls } = makeTx({ ...readyActor, readyTabs: ["ACTING"] });
    await syncReadyTabs(tx as unknown as Prisma.TransactionClient, "t1");
    expect(calls).toEqual(["lock", "read"]);
  });

  it("clears a value that no longer holds", async () => {
    const { tx } = makeTx({
      ...readyActor,
      readyTabs: ["ACTING"],
      _count: { externalCredits: 0, bookings: 0 },
    });
    expect(
      await syncReadyTabs(tx as unknown as Prisma.TransactionClient, "t1"),
    ).toEqual([]);
    expect(tx.talentProfile.update).toHaveBeenCalledWith({
      where: { id: "t1" },
      data: { readyTabs: [] },
    });
  });

  it("returns null for a missing talent", async () => {
    const { tx, calls } = makeTx(null);
    expect(
      await syncReadyTabs(tx as unknown as Prisma.TransactionClient, "nope"),
    ).toBeNull();
    expect(calls).toEqual(["lock", "read"]);
  });
});
