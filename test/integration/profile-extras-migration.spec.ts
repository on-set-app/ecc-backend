import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { PrismaClient } from "@prisma/client";

import {
  disconnectTestPrisma,
  getTestPrisma,
  withRollback,
} from "../helpers/database-test-helper";

// =============================================================================
// UX phase B3b — migration 20261221150000_ux_b3b_profile_extras.
// -----------------------------------------------------------------------------
// Global setup deployed it. This spec checks what the database itself holds
// to: the defaults an existing row reads, the country CHECK, no CHECK on
// archivedAt, and the one-live-voice-sample partial unique index, which live
// retired dialect samples never meet (also replayed from the file over them,
// in a transaction rolled back so the index is never left dropped); and, from
// the file, that it sets the lock timeout first and rewrites no stored value.
// =============================================================================

const MIGRATION_SQL = readFileSync(
  join(
    __dirname,
    "../../prisma/migrations/20261221150000_ux_b3b_profile_extras/migration.sql",
  ),
  "utf8",
);

/** The migration's statements, comments left out. */
const STATEMENTS = MIGRATION_SQL.split("\n")
  .filter((line) => !line.trimStart().startsWith("--"))
  .join("\n")
  .split(";")
  .map((s) => s.trim())
  .filter((s) => s.length > 0);

/** The voice-sample index, as the file builds it. */
const VOICE_INDEX = STATEMENTS.find((s) =>
  s.includes('"MediaAsset_talentId_voice_key"'),
);

const PHONE_PREFIX = "+2010772150";

describe("integration — profile extras migration (UX phase B3b)", () => {
  let prisma: PrismaClient;
  let seq = 0;

  const nextPhone = () => `${PHONE_PREFIX}${String(++seq).padStart(2, "0")}`;

  async function cleanup(): Promise<void> {
    await prisma.user.deleteMany({
      where: { phone: { startsWith: PHONE_PREFIX } },
    });
  }

  async function makeTalent(): Promise<string> {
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
      },
    });
    return profile.id;
  }

  async function makeProducer(): Promise<string> {
    const user = await prisma.user.create({
      data: { phone: nextPhone(), role: "PRODUCER" },
    });
    const profile = await prisma.producerProfile.create({
      data: {
        userId: user.id,
        companyName: "Migration Studio",
        companyType: "studio",
        city: "Cairo",
        governorate: "Cairo",
      },
    });
    return profile.id;
  }

  async function makeProject(status: "DRAFT" | "PUBLISHED"): Promise<string> {
    const project = await prisma.project.create({
      data: {
        producerId: await makeProducer(),
        title: "Migration Project",
        type: "FILM",
        description: "A long enough description to satisfy the schema.",
        city: "Cairo",
        governorate: "Cairo",
        status,
      },
    });
    return project.id;
  }

  /** The SQLSTATE a raw statement fails with, or null when it succeeds. */
  async function sqlState(sql: string, ...values: unknown[]) {
    try {
      await prisma.$executeRawUnsafe(sql, ...values);
      return null;
    } catch (err) {
      const meta = (err as { meta?: { code?: string } }).meta;
      return meta?.code ?? String(err);
    }
  }

  const insertMedia = (
    talentId: string,
    kind: "AUDIO" | "IMAGE",
    createdAt: string,
    deletedAt: string | null = null,
    opts: { client?: PrismaClient; dialect?: string } = {},
  ) =>
    (opts.client ?? prisma).mediaAsset.create({
      data: {
        talentId,
        kind,
        url: `https://example.test/media/${talentId}/${kind}/${createdAt}`,
        createdAt: new Date(createdAt),
        deletedAt: deletedAt ? new Date(deletedAt) : null,
        dialect: opts.dialect ?? null,
      },
    });
  /** A live per-dialect sample of the retired kind, as the old revision wrote. */
  const insertLegacy = (
    talentId: string,
    dialect: string,
    createdAt: string,
    client?: PrismaClient,
  ) => insertMedia(talentId, "AUDIO", createdAt, null, { client, dialect });

  beforeAll(async () => {
    prisma = getTestPrisma();
    await cleanup();
  });

  afterAll(async () => {
    await cleanup();
    await disconnectTestPrisma();
  });

  it("gives existing rows the never-set defaults", async () => {
    const talentId = await makeTalent();
    expect(
      await prisma.talentProfile.findUniqueOrThrow({
        where: { id: talentId },
        select: { inseamCm: true, shouldersCm: true, topSize: true },
      }),
    ).toEqual({ inseamCm: null, shouldersCm: null, topSize: null });

    const producerId = await makeProducer();
    expect(
      await prisma.producerProfile.findUniqueOrThrow({
        where: { id: producerId },
        select: { country: true, portfolioLinks: true },
      }),
    ).toEqual({ country: "EG", portfolioLinks: [] });

    const projectId = await makeProject("PUBLISHED");
    expect(
      (await prisma.project.findUniqueOrThrow({ where: { id: projectId } }))
        .archivedAt,
    ).toBeNull();
  });

  it("keeps the country two upper-case letters", async () => {
    const id = await makeProducer();
    const set = (country: string) =>
      sqlState(
        `UPDATE "ProducerProfile" SET "country" = $1 WHERE "id" = $2`,
        country,
        id,
      );
    expect(await set("SA")).toBeNull();
    // 23514 = check_violation
    expect(await set("sa")).toBe("23514");
    expect(await set("EGY")).toBe("23514");
    expect(await set("")).toBe("23514");
  });

  it("puts no CHECK on archivedAt: a revision that predates it can still move the row", async () => {
    const id = await makeProject("PUBLISHED");
    const set = (status: string, archivedAt: string | null) =>
      sqlState(
        `UPDATE "Project" SET "status" = $1::"ProjectStatus", "archivedAt" = $2::timestamp WHERE "id" = $3`,
        status,
        archivedAt,
        id,
      );
    expect(await set("DRAFT", "2026-12-21T10:00:00Z")).toBeNull();
    // The previous revision's submit leaves archivedAt behind.
    expect(await set("PENDING_REVIEW", "2026-12-21T10:00:00Z")).toBeNull();
    expect(await set("CLOSED", "2026-12-21T10:00:00Z")).toBeNull();
  });

  it("allows one live voice sample per talent, any number of deleted ones", async () => {
    const talentId = await makeTalent();
    await insertMedia(talentId, "AUDIO", "2026-01-01T00:00:00Z");
    await insertMedia(
      talentId,
      "AUDIO",
      "2026-01-02T00:00:00Z",
      "2026-01-03T00:00:00Z",
    );
    await insertMedia(
      talentId,
      "AUDIO",
      "2026-01-04T00:00:00Z",
      "2026-01-05T00:00:00Z",
    );
    await insertMedia(talentId, "IMAGE", "2026-01-06T00:00:00Z");
    await insertMedia(talentId, "IMAGE", "2026-01-07T00:00:00Z");

    await expect(
      insertMedia(talentId, "AUDIO", "2026-01-08T00:00:00Z"),
    ).rejects.toMatchObject({ code: "P2002" });

    // Another talent has their own.
    const other = await makeTalent();
    await insertMedia(other, "AUDIO", "2026-01-09T00:00:00Z");

    // Live retired dialect samples are outside the index, however many.
    await insertLegacy(talentId, "EGYPTIAN", "2026-01-10T00:00:00Z");
    await insertLegacy(talentId, "GULF", "2026-01-11T00:00:00Z");
  });

  it("builds the index over live retired dialect samples (two for one talent, one for another)", async () => {
    expect(VOICE_INDEX).toContain('"dialect" IS NULL');
    // Outside the transaction: it holds the table lock DROP INDEX takes.
    const two = await makeTalent();
    const one = await makeTalent();
    const built = await withRollback(async (tx) => {
      await tx.$executeRawUnsafe(
        'DROP INDEX IF EXISTS "MediaAsset_talentId_voice_key"',
      );
      await insertLegacy(two, "EGYPTIAN", "2026-01-01T00:00:00Z", tx);
      await insertLegacy(two, "LEVANTINE", "2026-01-02T00:00:00Z", tx);
      await insertLegacy(one, "GULF", "2026-01-03T00:00:00Z", tx);
      await tx.$executeRawUnsafe(VOICE_INDEX as string);
      const index = await tx.$queryRawUnsafe<unknown[]>(
        `SELECT 1 FROM pg_indexes WHERE indexname = 'MediaAsset_talentId_voice_key'`,
      );
      const live = await tx.mediaAsset.count({
        where: { talentId: { in: [two, one] }, deletedAt: null },
      });
      return { index: index.length, live };
    });
    // Built, and nothing soft-deleted to build it.
    expect(built).toEqual({ index: 1, live: 3 });

    // The rollback left the deployed index in place.
    const still = await prisma.$queryRawUnsafe<unknown[]>(
      `SELECT 1 FROM pg_indexes WHERE indexname = 'MediaAsset_talentId_voice_key'`,
    );
    expect(still).toHaveLength(1);
  });

  it("sets the lock timeout first and rewrites no stored value", () => {
    expect(STATEMENTS[0]).toBe("SET lock_timeout = '5s'");
    for (const statement of STATEMENTS) {
      expect(statement).not.toMatch(/^(UPDATE|DELETE|INSERT|TRUNCATE)\b/i);
    }
  });
});
