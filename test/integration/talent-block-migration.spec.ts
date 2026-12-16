import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { PrismaClient } from "@prisma/client";

import {
  disconnectTestPrisma,
  getTestPrisma,
} from "../helpers/database-test-helper";

// =============================================================================
// Round 4 set 3 (D, decision 7) — migration 20261216130000_r4s3_talent_block_reasons.
// -----------------------------------------------------------------------------
// Global setup already deployed it against an empty schema. This spec seeds
// set-2 blocks (the array only), runs the backfill part of the SAME file
// again — it is written to be re-runnable — and checks the rows: one per
// block in force, no reason, no note, dangling ids skipped, the arrays left
// as they were, and a stored reason never overwritten by a second run. For
// Report it rebuilds the set-2 table inside a rolled-back transaction, files
// a report there, and runs the migration's own ALTER on it.
// =============================================================================

const MIGRATION_SQL = readFileSync(
  join(
    __dirname,
    "../../prisma/migrations/20261216130000_r4s3_talent_block_reasons/migration.sql",
  ),
  "utf8",
);
const BACKFILL_MARKER = "-- ---- Backfill";
const BACKFILL_SQL = MIGRATION_SQL.slice(
  MIGRATION_SQL.indexOf(BACKFILL_MARKER),
);
const SCHEMA_SQL = MIGRATION_SQL.slice(
  0,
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

/** The migration's own statement that adds Report.source and blockReason. */
const REPORT_COLUMNS_SQL = statements(SCHEMA_SQL).filter((statement) =>
  statement.startsWith('ALTER TABLE "Report"'),
);

const PHONE_PREFIX = "+2010778317";

describe("integration — talent block reasons migration (round 4 set 3)", () => {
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
        companyName: `Migration Studio ${seq}`,
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
      },
    });
    return profile.id;
  }

  async function makeTalent(blockedProducers: string[]): Promise<string> {
    const user = await prisma.user.create({
      data: { phone: nextPhone(), role: "TALENT" },
    });
    const profile = await prisma.talentProfile.create({
      data: {
        userId: user.id,
        displayName: `Migration Talent ${seq}`,
        dob: new Date("1995-06-15T00:00:00.000Z"),
        gender: "FEMALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR"],
        languages: ["ARABIC"],
        skills: [],
        dialects: [],
        openToTravel: false,
        blockedProducers,
      },
    });
    return profile.id;
  }

  async function runBackfill(): Promise<void> {
    for (const statement of statements(BACKFILL_SQL)) {
      await prisma.$executeRawUnsafe(statement);
    }
  }

  const rowsOf = (talentId: string) =>
    prisma.talentProducerBlock.findMany({
      where: { talentId },
      orderBy: { producerId: "asc" },
    });

  beforeAll(async () => {
    prisma = getTestPrisma();
    await cleanup();
  });

  afterAll(async () => {
    await cleanup();
    await disconnectTestPrisma();
  });

  it("finds the backfill in the migration file", () => {
    expect(MIGRATION_SQL.indexOf(BACKFILL_MARKER)).toBeGreaterThan(0);
    expect(statements(BACKFILL_SQL)).toHaveLength(1);
    expect(REPORT_COLUMNS_SQL).toHaveLength(1);
  });

  it("gives every set-2 block a row without a reason, and is safe to run again", async () => {
    const a = await makeProducer();
    const b = await makeProducer();
    const unrelated = await makeProducer();
    // A duplicate entry and a producer that no longer exists.
    const legacy = await makeTalent([a, "gone-producer", b, a]);
    const untouched = await makeTalent([]);

    await runBackfill();

    const rows = await rowsOf(legacy);
    expect(rows.map((r) => r.producerId)).toEqual([a, b].sort());
    for (const row of rows) {
      expect(row).toMatchObject({ reason: null, note: null });
    }
    expect(await rowsOf(untouched)).toEqual([]);
    expect(
      await prisma.talentProducerBlock.count({
        where: { producerId: unrelated },
      }),
    ).toBe(0);
    // The array — what every reader uses — is left exactly as it was.
    const profile = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: legacy },
    });
    expect(profile.blockedProducers).toEqual([a, "gone-producer", b, a]);

    // A reason given since then survives a second run.
    await prisma.talentProducerBlock.update({
      where: { talentId_producerId: { talentId: legacy, producerId: a } },
      data: { reason: "SCAM", note: "asked for a deposit" },
    });
    await runBackfill();

    const again = await rowsOf(legacy);
    expect(again).toHaveLength(2);
    expect(again.find((r) => r.producerId === a)).toMatchObject({
      reason: "SCAM",
      note: "asked for a deposit",
    });
  });

  it("gives reports filed before it source DIRECT and no block reason", async () => {
    const producer = await makeProducer();
    const reporter = await prisma.user.create({
      data: { phone: nextPhone(), role: "TALENT" },
    });
    const reportId = `pre-migration-report-${seq}`;
    const ROLLBACK = Symbol("rollback");
    let after: { source: string; blockReason: string | null }[] = [];

    // All inside one transaction that is rolled back: the table goes back to
    // its set-2 shape, a report is filed, the migration's own Report
    // statement runs, and the row is read back.
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(
          `ALTER TABLE "Report" DROP COLUMN "source", DROP COLUMN "blockReason"`,
        );
        await tx.$executeRaw`
          INSERT INTO "Report" ("id", "reporterId", "subjectType", "subjectId", "reason")
          VALUES (${reportId}, ${reporter.id},
                  ${"PRODUCER_PROFILE"}::"ReportSubjectType", ${producer},
                  ${"SPAM"}::"ReportReason")`;
        for (const statement of REPORT_COLUMNS_SQL) {
          await tx.$executeRawUnsafe(statement);
        }
        after = await tx.$queryRaw`
          SELECT "source"::text AS "source", "blockReason"
          FROM "Report" WHERE "id" = ${reportId}`;
        throw ROLLBACK;
      }),
    ).rejects.toBe(ROLLBACK);

    expect(after).toEqual([{ source: "DIRECT", blockReason: null }]);
  });
});
