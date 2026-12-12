import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { PrismaClient } from "@prisma/client";

import {
  disconnectTestPrisma,
  getTestPrisma,
} from "../helpers/database-test-helper";

// =============================================================================
// Round 4 set 2 (S2-B) — migration 20261212110000_r4s2_producer_verification.
// -----------------------------------------------------------------------------
// Global setup already deployed it against an empty schema. This spec seeds
// the pre-migration shapes, runs the backfill part of the SAME file again —
// it is written to be re-runnable — and checks the rows: entityType from the
// account group, and grandfathered approvals (owner Q7) dated from the latest
// approved legacy document, ending 12 months later.
// =============================================================================

const MIGRATION_SQL = readFileSync(
  join(
    __dirname,
    "../../prisma/migrations/20261212110000_r4s2_producer_verification/migration.sql",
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

const PHONE_PREFIX = "+2010779224";

describe("integration — producer verification migration (round 4 set 2)", () => {
  let prisma: PrismaClient;
  let seq = 0;

  async function cleanup(): Promise<void> {
    await prisma.user.deleteMany({
      where: { phone: { startsWith: PHONE_PREFIX } },
    });
  }

  async function makeProducer(data: {
    companyType: string;
    verified?: boolean;
    updatedAt?: Date;
  }) {
    seq += 1;
    const user = await prisma.user.create({
      data: {
        phone: `${PHONE_PREFIX}${String(seq).padStart(2, "0")}`,
        role: "PRODUCER",
      },
    });
    const profile = await prisma.producerProfile.create({
      data: {
        userId: user.id,
        companyName: `Migration Studio ${seq}`,
        companyType: data.companyType,
        city: "Cairo",
        governorate: "Cairo",
        verified: data.verified ?? false,
        // The column's default: every row is COMPANY right after ADD COLUMN.
        entityType: "COMPANY",
      },
    });
    if (data.updatedAt) {
      await prisma.$executeRaw`UPDATE "ProducerProfile" SET "updatedAt" = ${data.updatedAt} WHERE id = ${profile.id}`;
    }
    return { userId: user.id, producerId: profile.id };
  }

  async function runBackfill(): Promise<void> {
    for (const statement of statements(BACKFILL_SQL)) {
      await prisma.$executeRawUnsafe(statement);
    }
  }

  const profileOf = (id: string) =>
    prisma.producerProfile.findUniqueOrThrow({ where: { id } });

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
    expect(statements(BACKFILL_SQL)).toHaveLength(5);
  });

  it("backfills entityType and grandfathered approvals, and is safe to run again", async () => {
    const freelancer = await makeProducer({ companyType: "freelance" });
    const studio = await makeProducer({ companyType: "studio" });

    // Verified on a legacy licence approved on 2026-03-10, after an older
    // registry approval; a rejected and a non-producer row must not count.
    const legacy = await makeProducer({
      companyType: "agency",
      verified: true,
    });
    const approvedAt = new Date("2026-03-10T08:00:00.000Z");
    await prisma.verification.createMany({
      data: [
        {
          userId: legacy.userId,
          kind: "COMMERCIAL_REGISTRY",
          status: "APPROVED",
          reviewedAt: new Date("2025-11-01T08:00:00.000Z"),
          createdAt: new Date("2025-10-30T08:00:00.000Z"),
        },
        {
          userId: legacy.userId,
          kind: "FILM_SYNDICATE",
          status: "APPROVED",
          reviewedAt: approvedAt,
          createdAt: new Date("2026-03-09T08:00:00.000Z"),
        },
        {
          userId: legacy.userId,
          kind: "PORTFOLIO_URL",
          documentUrl: "https://example.test/work",
          status: "REJECTED",
          reviewedAt: new Date("2026-04-01T08:00:00.000Z"),
        },
      ],
    });

    // Verified with nothing on file (set by hand): dated from updatedAt.
    const touched = new Date("2026-06-15T12:00:00.000Z");
    const manual = await makeProducer({
      companyType: "studio",
      verified: true,
      updatedAt: touched,
    });

    // A freelancer verified long ago: the approval has already ended.
    const old = await makeProducer({
      companyType: "freelance",
      verified: true,
    });
    await prisma.verification.create({
      data: {
        userId: old.userId,
        kind: "REFERENCE",
        documentUrl: "https://example.test/ref",
        status: "APPROVED",
        reviewedAt: new Date("2024-02-29T10:00:00.000Z"),
      },
    });

    await runBackfill();

    expect((await profileOf(freelancer.producerId)).entityType).toBe(
      "INDIVIDUAL",
    );
    const plain = await profileOf(studio.producerId);
    expect(plain).toMatchObject({
      entityType: "COMPANY",
      verified: false,
      verifiedAt: null,
      verificationExpiresAt: null,
      verifiedEntityType: null,
    });

    // The grandfathered approval covers the type the profile has now.
    const grandfathered = await profileOf(legacy.producerId);
    expect(grandfathered).toMatchObject({
      entityType: "COMPANY",
      verified: true,
      verifiedAt: approvedAt,
      verificationExpiresAt: new Date("2027-03-10T08:00:00.000Z"),
      verifiedEntityType: "COMPANY",
    });
    const legacyRows = await prisma.verification.findMany({
      where: { userId: legacy.userId },
      orderBy: { createdAt: "asc" },
    });
    expect(
      legacyRows.map((r) => [r.kind, r.expiresAt?.toISOString() ?? null]),
    ).toEqual(
      expect.arrayContaining([
        ["COMMERCIAL_REGISTRY", "2027-03-10T08:00:00.000Z"],
        ["FILM_SYNDICATE", "2027-03-10T08:00:00.000Z"],
        ["PORTFOLIO_URL", null],
      ]),
    );

    expect(await profileOf(manual.producerId)).toMatchObject({
      verifiedAt: touched,
      verificationExpiresAt: new Date("2027-06-15T12:00:00.000Z"),
    });

    // Postgres month arithmetic clamps to the month end, as addMonthsUtc does.
    expect(await profileOf(old.producerId)).toMatchObject({
      entityType: "INDIVIDUAL",
      verifiedAt: new Date("2024-02-29T10:00:00.000Z"),
      verificationExpiresAt: new Date("2025-02-28T10:00:00.000Z"),
      verifiedEntityType: "INDIVIDUAL",
    });

    // Re-running changes nothing — including a producer verified since.
    const snapshot = await prisma.producerProfile.findMany({
      where: { user: { phone: { startsWith: PHONE_PREFIX } } },
      orderBy: { id: "asc" },
    });
    await runBackfill();
    expect(
      await prisma.producerProfile.findMany({
        where: { user: { phone: { startsWith: PHONE_PREFIX } } },
        orderBy: { id: "asc" },
      }),
    ).toEqual(snapshot);
  });

  it("allows one PENDING verification per user and kind", async () => {
    const producer = await makeProducer({ companyType: "studio" });
    await prisma.verification.create({
      data: { userId: producer.userId, kind: "TAX_ID", status: "PENDING" },
    });
    await prisma.verification.create({
      data: {
        userId: producer.userId,
        kind: "COMMERCIAL_REGISTRY",
        status: "PENDING",
      },
    });
    await expect(
      prisma.verification.create({
        data: { userId: producer.userId, kind: "TAX_ID", status: "PENDING" },
      }),
    ).rejects.toMatchObject({ code: "P2002" });
    const indexes = await prisma.$queryRaw<{ indexname: string }[]>`
      SELECT indexname FROM pg_indexes
      WHERE tablename = 'Verification' AND indexname LIKE '%pending%'`;
    expect(indexes.map((i) => i.indexname)).toEqual([
      "Verification_userId_kind_pending_key",
    ]);
  });
});
