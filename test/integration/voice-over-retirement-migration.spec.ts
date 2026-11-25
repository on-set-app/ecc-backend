import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { MediaAsset, Prisma, PrismaClient } from "@prisma/client";

import { computeCompleteness } from "../../src/modules/talent/helpers/completeness";
import {
  disconnectTestPrisma,
  getTestPrisma,
} from "../helpers/database-test-helper";

// =============================================================================
// Production round 3 (decisions 1 and 2) — migration 20261124150000 retires
// voice-over: VOICE_OVER → ACTOR on talents, roles and saved searches, AUDIO
// voice samples soft-deleted, and every completeness score recomputed with
// the round-3 weights.
// -----------------------------------------------------------------------------
// The migration already ran (global setup deploys every migration) against an
// empty schema. This spec seeds the legacy shapes, runs the SAME file again —
// the idempotency contract: re-running it must be safe — and checks the rows.
// The completeness block re-implements the TS weight table in SQL, so the
// spec holds the two to the same answer on a spread of profiles.
// =============================================================================

const MIGRATION_SQL = readFileSync(
  join(
    __dirname,
    "../../prisma/migrations/20261124150000_retire_voice_over/migration.sql",
  ),
  "utf8",
);

const PHONE_PREFIX = "+2010779113";

type Category = Prisma.TalentProfileCreateInput["categories"];

describe("integration — voice-over retirement migration", () => {
  let prisma: PrismaClient;

  async function cleanup(): Promise<void> {
    await prisma.savedSearch.deleteMany();
    await prisma.mediaAsset.deleteMany();
    await prisma.role.deleteMany();
    await prisma.project.deleteMany();
    await prisma.producerProfile.deleteMany();
    await prisma.talentProfile.deleteMany();
    await prisma.user.deleteMany({
      where: { phone: { startsWith: PHONE_PREFIX } },
    });
  }

  async function makeTalent(
    suffix: string,
    data: Partial<Prisma.TalentProfileUncheckedCreateInput> & {
      categories?: Category;
    } = {},
  ) {
    const user = await prisma.user.create({
      data: { phone: `${PHONE_PREFIX}${suffix}`, role: "TALENT" },
    });
    return prisma.talentProfile.create({
      data: {
        userId: user.id,
        displayName: `Talent ${suffix}`,
        dob: new Date("1995-01-01T00:00:00.000Z"),
        gender: "FEMALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR"],
        languages: [],
        ...data,
      },
    });
  }

  function addMedia(
    talentId: string,
    data: Partial<Prisma.MediaAssetUncheckedCreateInput> = {},
  ): Promise<MediaAsset> {
    return prisma.mediaAsset.create({
      data: {
        talentId,
        kind: "IMAGE",
        url: `https://example.test/media/${talentId}/${Math.random()}`,
        ...data,
      },
    });
  }

  async function makeProject() {
    const user = await prisma.user.create({
      data: { phone: `${PHONE_PREFIX}00`, role: "PRODUCER" },
    });
    const producer = await prisma.producerProfile.create({
      data: {
        userId: user.id,
        companyName: "Mizan Studios",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
      },
    });
    return prisma.project.create({
      data: {
        producerId: producer.id,
        title: "Dubbing House",
        type: "FILM",
        description: "A long enough description to satisfy the schema.",
        city: "Cairo",
        governorate: "Cairo",
        status: "PUBLISHED",
      },
    });
  }

  function makeRole(
    projectId: string,
    data: Pick<Prisma.RoleUncheckedCreateInput, "category" | "categories">,
  ) {
    return prisma.role.create({
      data: {
        projectId,
        title: "Lead",
        payStatus: "UNPAID",
        description: "A role description long enough.",
        ...data,
      },
    });
  }

  async function runMigration(): Promise<void> {
    await prisma.$executeRawUnsafe(MIGRATION_SQL);
  }

  /** What the app itself would store for this talent right now. */
  async function expectedScore(talentId: string): Promise<number> {
    const talent = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: talentId },
      include: { mediaAssets: true },
    });
    return computeCompleteness(talent, talent.mediaAssets).score;
  }

  beforeAll(() => {
    prisma = getTestPrisma();
  });

  beforeEach(cleanup);

  afterAll(async () => {
    await cleanup();
    await disconnectTestPrisma();
  });

  it("maps talent VOICE_OVER to ACTOR, deduped, first-seen order kept", async () => {
    const only = await makeTalent("01", { categories: ["VOICE_OVER"] });
    const dup = await makeTalent("02", {
      categories: ["MODEL", "VOICE_OVER", "ACTOR"],
    });
    const first = await makeTalent("03", {
      categories: ["VOICE_OVER", "MODEL"],
    });
    const untouched = await makeTalent("04", {
      categories: ["EXTRA", "MODEL"],
    });

    await runMigration();

    const read = (id: string) =>
      prisma.talentProfile
        .findUniqueOrThrow({ where: { id } })
        .then((t) => t.categories);
    expect(await read(only.id)).toEqual(["ACTOR"]);
    expect(await read(dup.id)).toEqual(["MODEL", "ACTOR"]);
    expect(await read(first.id)).toEqual(["ACTOR", "MODEL"]);
    expect(await read(untouched.id)).toEqual(["EXTRA", "MODEL"]);
  });

  it("maps role categories and the deprecated scalar in lockstep", async () => {
    const project = await makeProject();
    const solo = await makeRole(project.id, {
      category: "VOICE_OVER",
      categories: ["VOICE_OVER"],
    });
    const second = await makeRole(project.id, {
      category: "MODEL",
      categories: ["MODEL", "VOICE_OVER"],
    });
    const dup = await makeRole(project.id, {
      category: "VOICE_OVER",
      categories: ["VOICE_OVER", "ACTOR"],
    });
    const untouched = await makeRole(project.id, {
      category: "EXTRA",
      categories: ["EXTRA"],
    });

    await runMigration();

    const read = (id: string) =>
      prisma.role.findUniqueOrThrow({
        where: { id },
        select: { category: true, categories: true },
      });
    expect(await read(solo.id)).toEqual({
      category: "ACTOR",
      categories: ["ACTOR"],
    });
    expect(await read(second.id)).toEqual({
      category: "MODEL",
      categories: ["MODEL", "ACTOR"],
    });
    expect(await read(dup.id)).toEqual({
      category: "ACTOR",
      categories: ["ACTOR"],
    });
    expect(await read(untouched.id)).toEqual({
      category: "EXTRA",
      categories: ["EXTRA"],
    });
  });

  it("re-points saved searches filtering on VOICE_OVER, leaving the rest of the query", async () => {
    const talent = await makeTalent("05");
    const voice = await prisma.savedSearch.create({
      data: {
        talentId: talent.id,
        name: "Dubbing",
        filters: { category: "VOICE_OVER", gender: "FEMALE" },
      },
    });
    const model = await prisma.savedSearch.create({
      data: {
        talentId: talent.id,
        name: "Models",
        filters: { category: "MODEL" },
      },
    });
    const open = await prisma.savedSearch.create({
      data: { talentId: talent.id, name: "Everything", filters: {} },
    });

    await runMigration();

    const read = (id: string) =>
      prisma.savedSearch
        .findUniqueOrThrow({ where: { id } })
        .then((s) => s.filters);
    expect(await read(voice.id)).toEqual({
      category: "ACTOR",
      gender: "FEMALE",
    });
    expect(await read(model.id)).toEqual({ category: "MODEL" });
    expect(await read(open.id)).toEqual({});
  });

  it("soft-deletes active AUDIO assets and nothing else", async () => {
    const talent = await makeTalent("06");
    const sample = await addMedia(talent.id, {
      kind: "AUDIO",
      dialect: "EGYPTIAN",
    });
    const earlier = new Date("2026-05-01T00:00:00.000Z");
    const alreadyGone = await addMedia(talent.id, {
      kind: "AUDIO",
      dialect: "SAIDI",
      deletedAt: earlier,
    });
    const photo = await addMedia(talent.id, { shotType: "HEADSHOT" });
    const video = await addMedia(talent.id, {
      kind: "VIDEO",
      isShowreel: true,
    });

    await runMigration();

    const read = (id: string) =>
      prisma.mediaAsset
        .findUniqueOrThrow({ where: { id } })
        .then((m) => m.deletedAt);
    expect(await read(sample.id)).not.toBeNull();
    expect(await read(alreadyGone.id)).toEqual(earlier);
    expect(await read(photo.id)).toBeNull();
    expect(await read(video.id)).toBeNull();
  });

  it("rescores every profile to exactly what computeCompleteness returns", async () => {
    // A spread that exercises every item, the attribute threshold on both
    // sides, whitespace-only text, the retired voice sample, and stale
    // stored scores the app never got round to rewriting.
    const empty = await makeTalent("10", {
      displayName: " A ",
      categories: [],
      completeness: 40,
    });
    const reelNoVoice = await makeTalent("11", {
      bio: "Cairo-based actor.",
      skills: ["سباحة", "جري", "رقص شرقي"],
      languages: ["ar"],
      heightCm: 170,
      completeness: 0,
    });
    await addMedia(reelNoVoice.id, { kind: "VIDEO", isShowreel: true });
    await addMedia(reelNoVoice.id, { shotType: "HEADSHOT", isPrimary: true });

    const voiceNoReel = await makeTalent("12", {
      bio: "   \n ",
      skills: ["سباحة", "جري"],
      socialLinks: [
        { platform: "INSTAGRAM", url: "https://instagram.com/voice" },
      ],
      completeness: 77,
    });
    await addMedia(voiceNoReel.id, { kind: "AUDIO", dialect: "EGYPTIAN" });
    await addMedia(voiceNoReel.id, { shotType: "FULL_BODY" });
    await addMedia(voiceNoReel.id, {
      shotType: "PROFILE",
      deletedAt: new Date("2026-06-01T00:00:00.000Z"),
    });

    const full = await makeTalent("13", {
      bio: "Everything filled in.",
      skills: ["سباحة", "جري", "رقص شرقي", "غناء"],
      languages: ["ar", "en"],
      heightCm: 182,
      socialLinks: [{ platform: "TIKTOK", url: "https://tiktok.com/@x" }],
      skinTone: "WHEAT",
      clothingSize: "M",
      shoeSizeEu: 43,
      hairColor: "BLACK",
      hairTexture: "WAVY",
      hairLength: "SHORT",
      eyeColor: "BROWN",
      hasTattoo: false,
      completeness: 95,
    });
    for (const shotType of [
      "HEADSHOT",
      "FULL_BODY",
      "PROFILE",
      "THREE_QUARTER",
      "DIGITALS",
    ] as const) {
      await addMedia(full.id, { shotType, isPrimary: shotType === "HEADSHOT" });
    }
    await addMedia(full.id, { kind: "VIDEO", isShowreel: true });
    await addMedia(full.id, { kind: "AUDIO", dialect: "LEVANTINE" });

    const sevenAttributes = await makeTalent("14", {
      skinTone: "WHEAT",
      clothingSize: "M",
      shoeSizeEu: 43,
      hairColor: "BLACK",
      hairTexture: "WAVY",
      hairLength: "SHORT",
      eyeColor: "BROWN",
      socialLinks: "not-an-array",
      // A video flagged as showreel only counts as VIDEO; a flagged image
      // does not.
      completeness: 12,
    });
    await addMedia(sevenAttributes.id, { isShowreel: true });
    await addMedia(sevenAttributes.id, { kind: "VIDEO", shotType: "HEADSHOT" });

    await runMigration();

    const ids = [empty, reelNoVoice, voiceNoReel, full, sevenAttributes].map(
      (t) => t.id,
    );
    for (const id of ids) {
      const row = await prisma.talentProfile.findUniqueOrThrow({
        where: { id },
      });
      expect({ id, score: row.completeness }).toEqual({
        id,
        score: await expectedScore(id),
      });
    }
    // Spot-check the round-3 weights themselves.
    const byId = async (id: string) =>
      (await prisma.talentProfile.findUniqueOrThrow({ where: { id } }))
        .completeness;
    expect(await byId(full.id)).toBe(100);
    // bio 10 + skills 10 + languages 5 + height 5 + display name 5 +
    // categories 5 + headshot 10 + primary 5 + showreel 10 = 65.
    expect(await byId(reelNoVoice.id)).toBe(65);
  });

  it("is idempotent: a second run changes nothing", async () => {
    const talent = await makeTalent("20", { categories: ["VOICE_OVER"] });
    await addMedia(talent.id, { kind: "AUDIO", dialect: "EGYPTIAN" });
    await addMedia(talent.id, { kind: "VIDEO", isShowreel: true });
    const project = await makeProject();
    await makeRole(project.id, {
      category: "VOICE_OVER",
      categories: ["VOICE_OVER"],
    });
    await prisma.savedSearch.create({
      data: {
        talentId: talent.id,
        name: "Dubbing",
        filters: { category: "VOICE_OVER" },
      },
    });

    await runMigration();
    const snapshot = async () => ({
      talents: await prisma.talentProfile.findMany({ orderBy: { id: "asc" } }),
      roles: await prisma.role.findMany({ orderBy: { id: "asc" } }),
      searches: await prisma.savedSearch.findMany({ orderBy: { id: "asc" } }),
      media: await prisma.mediaAsset.findMany({ orderBy: { id: "asc" } }),
    });
    const once = await snapshot();
    await runMigration();
    expect(await snapshot()).toEqual(once);
  });
});
