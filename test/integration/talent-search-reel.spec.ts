// =============================================================================
// Round 4 set 3 — the showreel summary on producer talent search rows
// (`TalentSearchRow.reel`), end to end against a real Postgres:
//   - a live showreel VIDEO gives `{ durationSec }`, rounded from durationMs;
//   - no showreel, a plain gallery video or a deleted showreel gives null;
//   - the primary headshot still comes through next to the reel.
// =============================================================================
import request from "supertest";
import type { Server } from "node:http";

import type { Prisma } from "@prisma/client";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

interface SearchItem {
  id: string;
  primaryPhotoUrl: string | null;
  reel?: { durationSec: number | null } | null;
}

describe("integration — talent search reel (round 4 set 3)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let tokens: TokenService;
  let server: Server;
  let phoneSeq = 0;

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    tokens = ctx.app.get(TokenService);
    server = ctx.app.getHttpServer() as Server;
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    await ctx.app.get(RedisService).getClient().flushdb();
    for (let attempt = 1; ; attempt += 1) {
      try {
        await prisma.$executeRawUnsafe('TRUNCATE TABLE "User" CASCADE');
        return;
      } catch (err) {
        const deadlock = String(err).includes("40P01");
        if (!deadlock || attempt >= 5) throw err;
        await new Promise((r) => setTimeout(r, 100 * attempt));
      }
    }
  });

  function nextPhone(): string {
    phoneSeq += 1;
    return `+2014${String(phoneSeq).padStart(8, "0")}`;
  }

  async function makeTalent(): Promise<string> {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        role: "TALENT",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    const talent = await prisma.talentProfile.create({
      data: {
        userId: user.id,
        displayName: `Talent ${phoneSeq}`,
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
    return talent.id;
  }

  async function addMedia(
    talentId: string,
    data: Partial<Prisma.MediaAssetUncheckedCreateInput>,
  ): Promise<void> {
    await prisma.mediaAsset.create({
      data: {
        talentId,
        kind: "IMAGE",
        url: `https://media.test/${talentId}/${Math.random()}`,
        ...data,
      },
    });
  }

  async function producerToken(): Promise<string> {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        role: "PRODUCER",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    await prisma.producerProfile.create({
      data: {
        userId: user.id,
        companyName: "Mizan",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified: true,
        canSearchTalent: true,
      },
    });
    return (await tokens.issuePair({ userId: user.id, role: "PRODUCER" }))
      .accessToken;
  }

  it("carries the live showreel's length, rounded to whole seconds", async () => {
    const token = await producerToken();

    const withReel = await makeTalent();
    await addMedia(withReel, {
      isPrimary: true,
      url: "https://media.test/headshot.jpg",
      thumbUrl: "https://media.test/headshot-thumb.jpg",
    });
    await addMedia(withReel, {
      kind: "VIDEO",
      isShowreel: true,
      durationMs: 94_600,
      position: 1,
    });
    // A second, plain gallery video must not be picked up as the reel.
    await addMedia(withReel, { kind: "VIDEO", durationMs: 5_000, position: 2 });

    const unknownLength = await makeTalent();
    await addMedia(unknownLength, { kind: "VIDEO", isShowreel: true });

    const plainVideo = await makeTalent();
    await addMedia(plainVideo, { kind: "VIDEO", durationMs: 30_000 });

    const deletedReel = await makeTalent();
    await addMedia(deletedReel, {
      kind: "VIDEO",
      isShowreel: true,
      durationMs: 30_000,
      deletedAt: new Date(),
    });

    const noMedia = await makeTalent();

    const res = await request(server)
      .get("/v1/talents?limit=50")
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    const byId = new Map(
      (res.body.items as SearchItem[]).map((item) => [item.id, item]),
    );

    expect(byId.get(withReel)).toMatchObject({
      primaryPhotoUrl: "https://media.test/headshot-thumb.jpg",
      reel: { durationSec: 95 },
    });
    expect(byId.get(unknownLength)?.reel).toEqual({ durationSec: null });
    expect(byId.get(plainVideo)?.reel).toBeNull();
    expect(byId.get(deletedReel)?.reel).toBeNull();
    expect(byId.get(noMedia)).toMatchObject({
      primaryPhotoUrl: null,
      reel: null,
    });
  });
});
