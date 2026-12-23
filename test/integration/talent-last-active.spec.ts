// =============================================================================
// TalentProfile.lastActiveAt follows real use. Any request a signed-in talent
// makes marks them active, at most once per 15 minutes, without the request
// waiting for the write (TalentActivityService).
// =============================================================================
import request from "supertest";
import type { Server } from "node:http";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { ACTIVITY_WINDOW_MS } from "../../src/modules/talent/activity/talent-activity.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

describe("integration — talent lastActiveAt", () => {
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

  async function makeTalent(lastActiveAt: Date) {
    phoneSeq += 1;
    const user = await prisma.user.create({
      data: {
        phone: `+2012${String(phoneSeq).padStart(8, "0")}`,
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
        gender: "MALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR"],
        languages: ["ARABIC"],
        skills: [],
        dialects: [],
        openToTravel: false,
        lastActiveAt,
      },
    });
    const token = (await tokens.issuePair({ userId: user.id, role: "TALENT" }))
      .accessToken;
    return { userId: user.id, token };
  }

  async function makeProducerToken(): Promise<string> {
    phoneSeq += 1;
    const user = await prisma.user.create({
      data: {
        phone: `+2012${String(phoneSeq).padStart(8, "0")}`,
        role: "PRODUCER",
        roleConfirmedAt: new Date(),
        locale: "ar",
      },
    });
    return (await tokens.issuePair({ userId: user.id, role: "PRODUCER" }))
      .accessToken;
  }

  const lastActiveOf = async (userId: string): Promise<Date> =>
    (
      await prisma.talentProfile.findUniqueOrThrow({
        where: { userId },
        select: { lastActiveAt: true },
      })
    ).lastActiveAt;

  /** The write is not awaited by the request: poll for it briefly. */
  async function waitForLastActiveAfter(
    userId: string,
    after: Date,
  ): Promise<Date> {
    for (let i = 0; i < 40; i++) {
      const at = await lastActiveOf(userId);
      if (at.getTime() > after.getTime()) return at;
      await new Promise((r) => setTimeout(r, 50));
    }
    return lastActiveOf(userId);
  }

  /** Long enough for a write that was started to have landed. */
  const settle = () => new Promise((r) => setTimeout(r, 400));

  it("a talent's request moves lastActiveAt from the sign-up date to now", async () => {
    const signedUp = new Date(Date.now() - 10 * DAY);
    const talent = await makeTalent(signedUp);
    const before = new Date();

    await request(server)
      .get("/v1/talents/me")
      .set("Authorization", `Bearer ${talent.token}`)
      .expect(200);

    const at = await waitForLastActiveAfter(talent.userId, signedUp);
    expect(at.getTime()).toBeGreaterThanOrEqual(before.getTime() - 1000);
    expect(at.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it("writes at most once per window for the same talent", async () => {
    const talent = await makeTalent(new Date(Date.now() - 2 * DAY));
    const auth = `Bearer ${talent.token}`;
    await request(server)
      .get("/v1/talents/me")
      .set("Authorization", auth)
      .expect(200);
    await waitForLastActiveAfter(talent.userId, new Date(Date.now() - DAY));

    // Wind the stored value back past the window: only the in-memory limit
    // now stands between the next request and a write.
    const wound = new Date(Date.now() - 2 * ACTIVITY_WINDOW_MS);
    await prisma.talentProfile.update({
      where: { userId: talent.userId },
      data: { lastActiveAt: wound },
    });
    await request(server)
      .get("/v1/talents/me")
      .set("Authorization", auth)
      .expect(200);
    await settle();
    expect((await lastActiveOf(talent.userId)).toISOString()).toBe(
      wound.toISOString(),
    );
  });

  it("leaves a value that is already inside the window alone (another instance wrote it)", async () => {
    const recent = new Date(Date.now() - 5 * MINUTE);
    const talent = await makeTalent(recent);
    await request(server)
      .get("/v1/talents/me")
      .set("Authorization", `Bearer ${talent.token}`)
      .expect(200);
    await settle();
    expect((await lastActiveOf(talent.userId)).toISOString()).toBe(
      recent.toISOString(),
    );
  });

  it("a producer's requests don't move any talent's lastActiveAt", async () => {
    const old = new Date(Date.now() - 3 * DAY);
    const talent = await makeTalent(old);
    const producerToken = await makeProducerToken();
    await request(server)
      .get("/v1/me")
      .set("Authorization", `Bearer ${producerToken}`);
    await settle();
    expect((await lastActiveOf(talent.userId)).toISOString()).toBe(
      old.toISOString(),
    );
  });
});
