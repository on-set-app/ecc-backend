import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { PrismaClient } from "@prisma/client";

import { PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED } from "@shared";

import {
  disconnectTestPrisma,
  getTestPrisma,
} from "../helpers/database-test-helper";
import { resetProducerAccountTypes } from "../helpers/producer-account-types";

// =============================================================================
// Round 4 set 3 (W5) — migration 20261216140000_r4s3_producer_account_types.
// -----------------------------------------------------------------------------
// Global setup already deployed it. This spec checks the seed it wrote, then
// seeds pre-migration profile shapes (no group, no type), runs the backfill
// part of the SAME file again — it is written to be re-runnable — and checks
// every profile lands on its group's default type without losing anything.
// =============================================================================

const MIGRATION_SQL = readFileSync(
  join(
    __dirname,
    "../../prisma/migrations/20261216140000_r4s3_producer_account_types/migration.sql",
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

const PHONE_PREFIX = "+2010779335";

describe("integration — producer account types migration (round 4 set 3)", () => {
  let prisma: PrismaClient;
  let seq = 0;

  async function cleanup(): Promise<void> {
    await prisma.producerProfile.deleteMany({
      where: { user: { phone: { startsWith: PHONE_PREFIX } } },
    });
    await prisma.user.deleteMany({
      where: { phone: { startsWith: PHONE_PREFIX } },
    });
  }

  async function makeProducer(data: {
    companyType: string;
    entityType?: "COMPANY" | "INDIVIDUAL";
    accountGroup?: "AGENCY" | "PRODUCTION_COMPANY" | "INDEPENDENT" | "BRAND";
    accountTypeKey?: string;
  }) {
    seq += 1;
    const user = await prisma.user.create({
      data: {
        phone: `${PHONE_PREFIX}${String(seq).padStart(2, "0")}`,
        role: "PRODUCER",
      },
    });
    return prisma.producerProfile.create({
      data: {
        userId: user.id,
        companyName: `Migration Studio ${seq}`,
        companyType: data.companyType,
        city: "Cairo",
        governorate: "Cairo",
        website: "https://example.test",
        entityType: data.entityType ?? "COMPANY",
        accountGroup: data.accountGroup ?? null,
        accountTypeKey: data.accountTypeKey ?? null,
      },
    });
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
    await resetProducerAccountTypes(prisma);
  });

  afterAll(async () => {
    await cleanup();
    await resetProducerAccountTypes(prisma);
    await disconnectTestPrisma();
  });

  it("finds the backfill in the migration file", () => {
    expect(MIGRATION_SQL.indexOf(BACKFILL_MARKER)).toBeGreaterThan(0);
    expect(statements(BACKFILL_SQL)).toHaveLength(2);
  });

  it("seeded each group's default type and one revision row", async () => {
    const rows = await prisma.producerAccountType.findMany({
      orderBy: { key: "asc" },
    });
    const seeded = PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED.groups.flatMap((g) =>
      g.types.map((t) => ({
        id: t.id,
        key: t.key,
        group: g.group,
        labelAr: t.label.ar,
        labelEn: t.label.en,
        archivedAt: null,
      })),
    );
    expect(rows).toEqual(
      expect.arrayContaining(seeded.map((row) => expect.objectContaining(row))),
    );
    expect(rows).toHaveLength(seeded.length);

    // Exactly one revision row (CHECK id = 1).
    await expect(
      prisma.$executeRawUnsafe(
        `INSERT INTO "ProducerAccountTypeMeta" ("id", "revision", "updatedAt") VALUES (2, 1, CURRENT_TIMESTAMP)`,
      ),
    ).rejects.toThrow(/ProducerAccountTypeMeta_single_row/);
  });

  it("gives every profile its group and default type, keeps the rest, and is safe to run again", async () => {
    const studio = await makeProducer({ companyType: "studio" });
    const agency = await makeProducer({ companyType: "agency" });
    const freelance = await makeProducer({
      companyType: "freelance",
      entityType: "INDIVIDUAL",
    });
    const brand = await makeProducer({ companyType: "brand" });
    // Values outside the four groups (written before set 2 or by hand).
    const legacyCompany = await makeProducer({
      companyType: "PRODUCTION_HOUSE",
    });
    const legacyPerson = await makeProducer({
      companyType: "PRODUCTION_HOUSE",
      entityType: "INDIVIDUAL",
    });
    // Already on a non-default type of its group: untouched.
    await prisma.producerAccountType.create({
      data: {
        id: "pat_casting_agency",
        key: "CASTING_AGENCY",
        group: "AGENCY",
        labelAr: "وكالة كاستنج",
        labelEn: "Casting Agency",
        position: 1,
      },
    });
    const chosen = await makeProducer({
      companyType: "agency",
      accountGroup: "AGENCY",
      accountTypeKey: "CASTING_AGENCY",
    });
    // The rollout window: an old revision changes companyType (and, as set 2
    // does, entityType with it) but knows nothing of accountGroup, so the
    // stored group and type keep the old values. companyType wins, the type
    // resets to the new group's default.
    const movedToBrand = await makeProducer({
      companyType: "brand",
      accountGroup: "AGENCY",
      accountTypeKey: "CASTING_AGENCY",
    });
    const movedToFreelance = await makeProducer({
      companyType: "freelance",
      entityType: "INDIVIDUAL",
      accountGroup: "PRODUCTION_COMPANY",
      accountTypeKey: "MEDIA_PRODUCTION_HOUSE",
    });
    // A legacy companyType outside the four says nothing: the stored group
    // stays.
    const legacyStored = await makeProducer({
      companyType: "PRODUCTION_HOUSE",
      accountGroup: "AGENCY",
      accountTypeKey: "ADVERTISING_AGENCY",
    });

    await runBackfill();

    const expected: [{ id: string }, string, string][] = [
      [studio, "PRODUCTION_COMPANY", "MEDIA_PRODUCTION_HOUSE"],
      [agency, "AGENCY", "ADVERTISING_AGENCY"],
      [freelance, "INDEPENDENT", "PRODUCER"],
      [brand, "BRAND", "BRAND"],
      [legacyCompany, "PRODUCTION_COMPANY", "MEDIA_PRODUCTION_HOUSE"],
      [legacyPerson, "INDEPENDENT", "PRODUCER"],
      [chosen, "AGENCY", "CASTING_AGENCY"],
      [movedToBrand, "BRAND", "BRAND"],
      [movedToFreelance, "INDEPENDENT", "PRODUCER"],
      [legacyStored, "AGENCY", "ADVERTISING_AGENCY"],
    ];
    for (const [row, accountGroup, accountTypeKey] of expected) {
      expect(await profileOf(row.id)).toMatchObject({
        accountGroup,
        accountTypeKey,
      });
    }

    // Nothing else moves: companyType and entityType stay, the new free-text
    // fields start empty.
    expect(await profileOf(legacyPerson.id)).toMatchObject({
      companyType: "PRODUCTION_HOUSE",
      entityType: "INDIVIDUAL",
      website: "https://example.test",
      contactName: null,
      jobTitle: null,
      about: null,
      socialLinks: [],
    });

    // Idempotent: a second pass changes nothing.
    const before = await Promise.all(
      expected.map(([row]) => profileOf(row.id)),
    );
    await runBackfill();
    const after = await Promise.all(expected.map(([row]) => profileOf(row.id)));
    expect(after).toEqual(before);
  });
});
