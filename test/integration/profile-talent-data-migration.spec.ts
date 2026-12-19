import type { PrismaClient } from "@prisma/client";

import {
  disconnectTestPrisma,
  getTestPrisma,
} from "../helpers/database-test-helper";

// =============================================================================
// Talent profile phase (B1) — migration 20261219150000_profile_talent_data.
// -----------------------------------------------------------------------------
// Global setup deployed it. This spec checks what the database itself holds
// to: the defaults an existing row reads, the CHECKs (playing age pair,
// busyUntil only while BUSY, the intro a video and never the showreel), the
// one-live-intro partial unique index, and the NATURAL shot type.
// =============================================================================

const PHONE_PREFIX = "+2010771950";

describe("integration — profile talent data migration (B1)", () => {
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

  beforeAll(async () => {
    prisma = getTestPrisma();
    await cleanup();
  });

  afterAll(async () => {
    await cleanup();
    await disconnectTestPrisma();
  });

  it("gives an existing row the never-set defaults", async () => {
    const id = await makeTalent();
    const row = await prisma.talentProfile.findUniqueOrThrow({
      where: { id },
    });
    expect(row).toMatchObject({
      playingAgeMin: null,
      playingAgeMax: null,
      training: [],
      recentBrands: [],
      notOpenTo: [],
      chestCm: null,
      waistCm: null,
      hipsCm: null,
      availabilityStatus: "OPEN",
      busyUntil: null,
    });
  });

  it("keeps the playing age both-or-neither with min <= max", async () => {
    const id = await makeTalent();
    const set = (min: number | null, max: number | null) =>
      sqlState(
        `UPDATE "TalentProfile" SET "playingAgeMin" = $1, "playingAgeMax" = $2 WHERE "id" = $3`,
        min,
        max,
        id,
      );
    expect(await set(20, 30)).toBeNull();
    expect(await set(25, 25)).toBeNull();
    expect(await set(null, null)).toBeNull();
    // 23514 = check_violation
    expect(await set(20, null)).toBe("23514");
    expect(await set(null, 30)).toBe("23514");
    expect(await set(31, 30)).toBe("23514");
  });

  it("keeps busyUntil set exactly while BUSY", async () => {
    const id = await makeTalent();
    const set = (status: string, day: string | null) =>
      sqlState(
        `UPDATE "TalentProfile" SET "availabilityStatus" = $1::"AvailabilityStatus", "busyUntil" = $2::date WHERE "id" = $3`,
        status,
        day,
        id,
      );
    expect(await set("BUSY", "2027-01-15")).toBeNull();
    expect(await set("OPEN", null)).toBeNull();
    expect(await set("NOT_LOOKING", null)).toBeNull();
    expect(await set("BUSY", null)).toBe("23514");
    expect(await set("OPEN", "2027-01-15")).toBe("23514");
    expect(await set("NOT_LOOKING", "2027-01-15")).toBe("23514");
  });

  it("stores busyUntil as a calendar day", async () => {
    const id = await makeTalent();
    await prisma.talentProfile.update({
      where: { id },
      data: {
        availabilityStatus: "BUSY",
        busyUntil: new Date("2027-01-15T00:00:00.000Z"),
      },
    });
    const [row] = await prisma.$queryRawUnsafe<{ day: string }[]>(
      `SELECT "busyUntil"::text AS day FROM "TalentProfile" WHERE "id" = $1`,
      id,
    );
    expect(row.day).toBe("2027-01-15");
  });

  it("accepts the NATURAL shot type", async () => {
    const talentId = await makeTalent();
    const asset = await prisma.mediaAsset.create({
      data: {
        talentId,
        kind: "IMAGE",
        url: `https://media.test/${talentId}/natural.jpg`,
        shotType: "NATURAL",
      },
    });
    expect(asset.shotType).toBe("NATURAL");
    expect(asset.isIntro).toBe(false);
  });

  it("allows isIntro only on a VIDEO, never with isShowreel", async () => {
    const talentId = await makeTalent();
    const insert = (kind: string, isIntro: boolean, isShowreel: boolean) =>
      sqlState(
        `INSERT INTO "MediaAsset" ("id", "talentId", "kind", "url", "isIntro", "isShowreel")
         VALUES (gen_random_uuid()::text, $1, $2::"MediaKind", $3, $4, $5)`,
        talentId,
        kind,
        `https://media.test/${talentId}/${Math.random()}`,
        isIntro,
        isShowreel,
      );
    expect(await insert("IMAGE", true, false)).toBe("23514");
    expect(await insert("VIDEO", true, true)).toBe("23514");
    expect(await insert("VIDEO", true, false)).toBeNull();
    expect(await insert("VIDEO", false, true)).toBeNull();
  });

  it("keeps one live intro per talent (partial unique index)", async () => {
    const a = await makeTalent();
    const b = await makeTalent();
    const video = (talentId: string, data: object = {}) =>
      prisma.mediaAsset.create({
        data: {
          talentId,
          kind: "VIDEO",
          url: `https://media.test/${talentId}/${Math.random()}`,
          ...data,
        },
      });
    await video(a, { isIntro: true });
    // A second live intro for the same talent loses (P2002 = unique).
    await expect(video(a, { isIntro: true })).rejects.toMatchObject({
      code: "P2002",
    });
    // A deleted intro does not count; another talent's intro does not either.
    await video(a, { isIntro: true, deletedAt: new Date() });
    await video(b, { isIntro: true });

    const [index] = await prisma.$queryRawUnsafe<{ indexdef: string }[]>(
      `SELECT indexdef FROM pg_indexes WHERE indexname = 'MediaAsset_talentId_intro_key'`,
    );
    expect(index.indexdef).toContain("UNIQUE");
    expect(index.indexdef).toContain('"isIntro"');
    expect(index.indexdef).toContain('"deletedAt" IS NULL');
  });
});
