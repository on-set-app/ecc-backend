import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { PrismaClient } from "@prisma/client";

import {
  disconnectTestPrisma,
  getTestPrisma,
} from "../helpers/database-test-helper";

// =============================================================================
// Round 4 set 3 follow-up — migration 20261216150000_r4s3_talent_block_outcome.
// -----------------------------------------------------------------------------
// Global setup already deployed it against an empty schema. This spec seeds
// blocks and reports as an earlier build left them (no counts, no link), runs
// the backfill part of the SAME file again (it is written to be re-runnable)
// and checks which rows get a reportId: only where the data proves which
// report the latest alsoReport run filed or matched. Counts are never
// backfilled.
// =============================================================================

const MIGRATION_SQL = readFileSync(
  join(
    __dirname,
    "../../prisma/migrations/20261216150000_r4s3_talent_block_outcome/migration.sql",
  ),
  "utf8",
);
const BACKFILL_MARKER = "-- ---- Backfill";
const BACKFILL_SQL = MIGRATION_SQL.slice(
  MIGRATION_SQL.indexOf(BACKFILL_MARKER),
);

/** Plain statements: the backfill has no functions or quoted semicolons. */
function statements(sql: string): string[] {
  return sql
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

const PHONE_PREFIX = "+2010778643";
const BLOCKED_AT = new Date("2026-12-10T10:00:00.000Z");
const minutes = (n: number) => new Date(BLOCKED_AT.getTime() + n * 60_000);

type Source = "DIRECT" | "BLOCK";
type Status = "OPEN" | "REVIEWING" | "RESOLVED" | "DISMISSED";

describe("integration — talent block outcome migration (round 4 set 3)", () => {
  let prisma: PrismaClient;
  let seq = 0;

  const nextPhone = () => `${PHONE_PREFIX}${String(++seq).padStart(2, "0")}`;

  async function cleanup(): Promise<void> {
    await prisma.user.deleteMany({
      where: { phone: { startsWith: PHONE_PREFIX } },
    });
  }

  async function makeProducer(): Promise<string> {
    const user = await prisma.user.create({
      data: { phone: nextPhone(), role: "PRODUCER" },
    });
    const profile = await prisma.producerProfile.create({
      data: {
        userId: user.id,
        companyName: `Outcome Studio ${seq}`,
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
      },
    });
    return profile.id;
  }

  async function makeTalent(): Promise<{ id: string; userId: string }> {
    const user = await prisma.user.create({
      data: { phone: nextPhone(), role: "TALENT" },
    });
    const profile = await prisma.talentProfile.create({
      data: {
        userId: user.id,
        displayName: `Outcome Talent ${seq}`,
        dob: new Date("1995-06-15T00:00:00.000Z"),
        gender: "FEMALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR"],
        languages: ["ARABIC"],
        skills: [],
        dialects: [],
        openToTravel: false,
      },
    });
    return { id: profile.id, userId: user.id };
  }

  /** A block row as an earlier build wrote it: no counts, no link. */
  async function makeBlock(talentId: string, producerId: string) {
    await prisma.talentProducerBlock.create({
      data: { talentId, producerId, createdAt: BLOCKED_AT },
    });
  }

  async function makeReport(
    reporterId: string,
    producerId: string,
    at: Date,
    source: Source,
    status: Status = "OPEN",
  ): Promise<string> {
    const report = await prisma.report.create({
      data: {
        reporterId,
        subjectType: "PRODUCER_PROFILE",
        subjectId: producerId,
        reason: "OTHER",
        source,
        status,
        createdAt: at,
      },
    });
    return report.id;
  }

  async function runBackfill(): Promise<void> {
    for (const statement of statements(BACKFILL_SQL)) {
      await prisma.$executeRawUnsafe(statement);
    }
  }

  const rowOf = (talentId: string, producerId: string) =>
    prisma.talentProducerBlock.findUniqueOrThrow({
      where: { talentId_producerId: { talentId, producerId } },
    });

  beforeAll(async () => {
    prisma = getTestPrisma();
    await cleanup();
  });

  afterAll(async () => {
    await cleanup();
    await disconnectTestPrisma();
  });

  beforeEach(cleanup);

  it("finds one backfill statement in the migration file", () => {
    expect(MIGRATION_SQL.indexOf(BACKFILL_MARKER)).toBeGreaterThan(0);
    expect(statements(BACKFILL_SQL)).toHaveLength(1);
  });

  it("links the block's own BLOCK report, the latest one, and leaves the counts null", async () => {
    const talent = await makeTalent();
    const producer = await makeProducer();
    await makeBlock(talent.id, producer);
    // Filed with the block (same instant), decided; then a repeat filed a
    // second one.
    await makeReport(talent.userId, producer, BLOCKED_AT, "BLOCK", "DISMISSED");
    const latest = await makeReport(
      talent.userId,
      producer,
      minutes(5),
      "BLOCK",
    );

    await runBackfill();

    expect(await rowOf(talent.id, producer)).toMatchObject({
      reportId: latest,
      withdrawnApplications: null,
      declinedBookings: null,
      declinedInvitations: null,
      closedThreads: null,
    });
  });

  it("leaves null what it cannot prove", async () => {
    const producer = await makeProducer();

    // No report at all.
    const none = await makeTalent();
    await makeBlock(none.id, producer);

    // Only a BLOCK report from before this row: an earlier block of the
    // pair, since unblocked (this block may never have asked for a report).
    const earlier = await makeTalent();
    await makeBlock(earlier.id, producer);
    await makeReport(
      earlier.userId,
      producer,
      minutes(-60),
      "BLOCK",
      "RESOLVED",
    );

    // A DIRECT report after the block's BLOCK one: a later alsoReport run
    // may have matched it, so the BLOCK one may not be the latest link.
    const directLater = await makeTalent();
    await makeBlock(directLater.id, producer);
    await makeReport(
      directLater.userId,
      producer,
      minutes(1),
      "BLOCK",
      "DISMISSED",
    );
    await makeReport(directLater.userId, producer, minutes(2), "DIRECT");

    // Only a DIRECT report (a match cannot be told from no report).
    const directOnly = await makeTalent();
    await makeBlock(directOnly.id, producer);
    await makeReport(directOnly.userId, producer, minutes(1), "DIRECT");

    await runBackfill();

    for (const t of [none, earlier, directLater, directOnly]) {
      expect((await rowOf(t.id, producer)).reportId).toBeNull();
    }
  });

  it("only links the talent's own report on the same producer", async () => {
    const talent = await makeTalent();
    const stranger = await makeTalent();
    const producer = await makeProducer();
    const otherProducer = await makeProducer();
    await makeBlock(talent.id, producer);
    await makeReport(stranger.userId, producer, minutes(1), "BLOCK");
    await makeReport(talent.userId, otherProducer, minutes(1), "BLOCK");

    await runBackfill();

    expect((await rowOf(talent.id, producer)).reportId).toBeNull();
  });

  it("keeps a stored link and is safe to run again", async () => {
    const producer = await makeProducer();
    const linked = await makeTalent();
    await makeBlock(linked.id, producer);
    const stored = await makeReport(
      linked.userId,
      producer,
      minutes(1),
      "BLOCK",
      "DISMISSED",
    );
    await prisma.talentProducerBlock.update({
      where: {
        talentId_producerId: { talentId: linked.id, producerId: producer },
      },
      data: { reportId: stored },
    });
    // A newer BLOCK report the stored link must not be swapped for.
    await makeReport(linked.userId, producer, minutes(2), "BLOCK");

    const fresh = await makeTalent();
    await makeBlock(fresh.id, producer);
    const freshReport = await makeReport(
      fresh.userId,
      producer,
      BLOCKED_AT,
      "BLOCK",
    );

    await runBackfill();
    const before = await prisma.talentProducerBlock.findMany({
      where: { producerId: producer },
      orderBy: { talentId: "asc" },
    });
    await runBackfill();
    const after = await prisma.talentProducerBlock.findMany({
      where: { producerId: producer },
      orderBy: { talentId: "asc" },
    });

    expect(after).toEqual(before);
    expect((await rowOf(linked.id, producer)).reportId).toBe(stored);
    expect((await rowOf(fresh.id, producer)).reportId).toBe(freshReport);
  });
});
