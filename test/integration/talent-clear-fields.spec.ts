// =============================================================================
// PATCH /v1/talents/me clears height, weight and bio when they come as null,
// and a missing key leaves the stored value (older builds).
// =============================================================================
import request from "supertest";
import type { Server } from "node:http";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

describe("integration — clearing height, weight and bio", () => {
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
    await prisma.$executeRawUnsafe('TRUNCATE TABLE "User" CASCADE');
  });

  async function makeTalent() {
    phoneSeq += 1;
    const user = await prisma.user.create({
      data: {
        phone: `+2013${String(phoneSeq).padStart(8, "0")}`,
        role: "TALENT",
        roleConfirmedAt: new Date(),
        locale: "ar",
      },
    });
    await prisma.talentProfile.create({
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
    const token = (await tokens.issuePair({ userId: user.id, role: "TALENT" }))
      .accessToken;
    const patch = (body: object) =>
      request(server)
        .patch("/v1/talents/me")
        .set("Authorization", `Bearer ${token}`)
        .send(body);
    const stored = () =>
      prisma.talentProfile.findUniqueOrThrow({
        where: { userId: user.id },
        select: {
          heightCm: true,
          weightKg: true,
          bio: true,
          completeness: true,
        },
      });
    return { patch, stored };
  }

  it("null erases height and weight, and completeness drops with them", async () => {
    const talent = await makeTalent();
    await talent.patch({ heightCm: 175, weightKg: 70 }).expect(200);
    const filled = await talent.stored();
    expect(filled).toMatchObject({ heightCm: 175, weightKg: 70 });

    const res = await talent
      .patch({ heightCm: null, weightKg: null })
      .expect(200);
    expect(res.body.heightCm).toBeNull();
    expect(res.body.weightKg).toBeNull();
    const cleared = await talent.stored();
    expect(cleared).toMatchObject({ heightCm: null, weightKg: null });
    expect(cleared.completeness).toBeLessThan(filled.completeness);
  });

  it("null erases the bio", async () => {
    const talent = await makeTalent();
    await talent.patch({ bio: "Stage and screen." }).expect(200);
    await talent.patch({ bio: null }).expect(200);
    expect((await talent.stored()).bio).toBeNull();
  });

  it("a write that leaves the keys out keeps height, weight and bio", async () => {
    const talent = await makeTalent();
    await talent
      .patch({ heightCm: 180, weightKg: 82, bio: "Stage and screen." })
      .expect(200);
    await talent.patch({ displayName: "Renamed Talent" }).expect(200);
    expect(await talent.stored()).toMatchObject({
      heightCm: 180,
      weightKg: 82,
      bio: "Stage and screen.",
    });
  });

  it("an out-of-range value is still refused", async () => {
    const talent = await makeTalent();
    await talent.patch({ heightCm: 99 }).expect(400);
    await talent.patch({ weightKg: 0 }).expect(400);
  });
});
