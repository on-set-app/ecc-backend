// =============================================================================
// Talent search phase — speed: GET /v1/talents and GET /v1/talents/count over
// 50,000 made-up profiles in the test database. Opt-in, so CI time stays as
// it is:
//
//   TALENT_SEARCH_SPEED=1 pnpm test:integration test/integration/talent-search-speed.spec.ts
//
// The profiles are generated in SQL (names like "Speed 123", spread over the
// governorates, types, skills, languages, dialects, heights, builds, hair
// colors and availability) and the timings are of the whole HTTP request,
// guard, validation and JSON included. Each query runs a few times; the
// median must stay under 300 ms. Never point this at a shared database: it
// truncates "User" like every integration suite.
// =============================================================================
import request from "supertest";
import type { Server } from "node:http";

import { toPlatformDay } from "../../src/shared/scheduling/platform-day";
import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

const PROFILES = 50_000;
const BUDGET_MS = 300;
const RUNS = 5;

const run = process.env.TALENT_SEARCH_SPEED === "1" ? describe : describe.skip;

run("speed — talent search over 50,000 profiles", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let server: Server;
  let token: string;
  const timings: Array<[string, number]> = [];

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    server = ctx.app.getHttpServer() as Server;
    await ctx.app.get(RedisService).getClient().flushdb();
    await prisma.$executeRawUnsafe('TRUNCATE TABLE "User" CASCADE');

    await prisma.$executeRawUnsafe(`
      INSERT INTO "User" ("id", "phone", "role", "roleConfirmedAt", "locale", "updatedAt")
      SELECT 'speeduser' || lpad(g::text, 16, '0'), '+2015' || lpad(g::text, 8, '0'),
             'TALENT', now(), 'en', now()
      FROM generate_series(1, ${PROFILES}) g`);
    await prisma.$executeRawUnsafe(`
      INSERT INTO "TalentProfile" (
        "id", "userId", "displayName", "stageName", "dob", "gender", "city", "governorate",
        "categories", "skills", "languages", "dialects", "heightCm", "build", "hairColor",
        "availabilityStatus", "busyUntil", "availableFrom", "completeness", "readyTabs",
        "lastActiveAt", "hideAge", "updatedAt")
      SELECT
        'speedtalent' || lpad(g::text, 14, '0'),
        'speeduser' || lpad(g::text, 16, '0'),
        CASE WHEN g % 7 = 0 THEN 'أمينة ' || g ELSE 'Speed ' || g END,
        CASE WHEN g % 11 = 0 THEN 'هدى ' || g END,
        now() - make_interval(years => 18 + g % 45, days => g % 300),
        (ARRAY['FEMALE','MALE','OTHER'])[1 + g % 3]::"Gender",
        'City',
        (ARRAY['Cairo','Giza','Alexandria','Aswan','Luxor','Suez','Minya','Sohag'])[1 + g % 8],
        ARRAY[(ARRAY['ACTOR','EXTRA','FASHION_MODEL','VOICE_OVER','COMMERCIAL_TALENT','CONTENT_CREATOR'])[1 + g % 6]]::"TalentCategory"[],
        CASE g % 5 WHEN 0 THEN ARRAY[]::text[] WHEN 1 THEN ARRAY['Fencing'] WHEN 2 THEN ARRAY['Fencing','Juggling'] WHEN 3 THEN ARRAY['Riding'] ELSE ARRAY['Swimming','Riding'] END,
        CASE g % 4 WHEN 0 THEN ARRAY['Arabic'] WHEN 1 THEN ARRAY['Arabic','English'] WHEN 2 THEN ARRAY['EN'] ELSE ARRAY['Arabic','French'] END,
        CASE g % 3 WHEN 0 THEN ARRAY[]::"Dialect"[] WHEN 1 THEN ARRAY['EGYPTIAN']::"Dialect"[] ELSE ARRAY['SAIDI','EGYPTIAN']::"Dialect"[] END,
        CASE WHEN g % 4 = 0 THEN NULL ELSE 150 + g % 50 END,
        CASE WHEN g % 5 = 0 THEN NULL ELSE (ARRAY['SLIM','AVERAGE','ATHLETIC','BROAD'])[1 + g % 4]::"BodyBuild" END,
        CASE WHEN g % 6 = 0 THEN NULL ELSE (ARRAY['BLACK','DARK_BROWN','BLONDE'])[1 + g % 3]::"HairColor" END,
        (ARRAY['OPEN','OPEN','BUSY','LIMITED','NOT_LOOKING'])[1 + g % 5]::"AvailabilityStatus",
        CASE WHEN g % 5 = 2 THEN (current_date + (g % 30))::date END,
        CASE WHEN g % 5 = 3 AND g % 2 = 0 THEN (current_date + (g % 30))::date END,
        g % 101,
        CASE WHEN g % 3 = 0 THEN ARRAY['ACTING']::"ProfileTab"[] ELSE ARRAY[]::"ProfileTab"[] END,
        now() - make_interval(mins => g),
        g % 9 = 0,
        now()
      FROM generate_series(1, ${PROFILES}) g`);
    await prisma.$executeRawUnsafe(`
      INSERT INTO "MediaAsset" ("id", "talentId", "kind", "url", "isShowreel")
      SELECT 'speedmedia' || lpad(g::text, 15, '0'), 'speedtalent' || lpad(g::text, 14, '0'),
             'VIDEO', 'https://example.test/m/' || g, true
      FROM generate_series(1, ${PROFILES}, 10) g`);
    await prisma.$executeRawUnsafe('ANALYZE "TalentProfile"');
    await prisma.$executeRawUnsafe('ANALYZE "MediaAsset"');

    const user = await prisma.user.create({
      data: {
        phone: "+201499999999",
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
    token = (
      await ctx.app
        .get(TokenService)
        .issuePair({ userId: user.id, role: "PRODUCER" })
    ).accessToken;
  }, 300_000);

  afterAll(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE TABLE "User" CASCADE');
    // eslint-disable-next-line no-console
    console.log(
      timings
        .map(
          ([label, ms]) => `${String(ms.toFixed(0)).padStart(5)} ms  ${label}`,
        )
        .join("\n"),
    );
    await ctx.close();
  });

  async function median(path: string): Promise<number> {
    const times: number[] = [];
    for (let i = 0; i < RUNS; i += 1) {
      const started = process.hrtime.bigint();
      await request(server)
        .get(path)
        .set("Authorization", `Bearer ${token}`)
        .expect(200);
      times.push(Number(process.hrtime.bigint() - started) / 1e6);
    }
    times.sort((a, b) => a - b);
    return times[Math.floor(times.length / 2)];
  }

  const freeFrom = toPlatformDay(new Date(Date.now() + 10 * 86_400_000));
  const cases: Array<[string, string]> = [
    ["no filter", "/v1/talents?limit=20"],
    ["one type (ready first)", "/v1/talents?limit=20&category=ACTOR"],
    ["best fit, no type", "/v1/talents?limit=20&sort=BEST_FIT"],
    [
      "name, Arabic folded",
      "/v1/talents?limit=20&q=%D8%A7%D9%85%D9%8A%D9%86%D9%87",
    ],
    [
      "every filter, with maybes",
      `/v1/talents?limit=20&includeMaybe=true&sort=BEST_FIT&governorate=Cairo&governorate=Giza&category=ACTOR&category=MODEL&gender=FEMALE&ageMin=20&ageMax=40&skills=Fencing&languages=English&dialects=EGYPTIAN&heightMin=160&heightMax=190&build=SLIM&build=ATHLETIC&hairColor=BLACK&freeFrom=${freeFrom}&hasReel=true`,
    ],
    [
      "rare filters (few matches)",
      "/v1/talents?limit=20&skills=Juggling&dialects=SAIDI&governorate=Aswan&languages=French",
    ],
    ["count, no filter", "/v1/talents/count"],
    [
      "count, every filter",
      `/v1/talents/count?governorate=Cairo&governorate=Giza&category=ACTOR&gender=FEMALE&ageMin=20&ageMax=40&skills=Fencing&languages=English&dialects=EGYPTIAN&heightMin=160&build=SLIM&hairColor=BLACK&freeFrom=${freeFrom}&hasReel=true`,
    ],
    [
      "count with suggestions (zero result)",
      "/v1/talents/count?suggest=true&governorate=Aswan&skills=Swimming&skills=Fencing&languages=French&dialects=SAIDI&hasReel=true&heightMin=195",
    ],
    [
      "count with suggestions, 21 values to drop",
      `/v1/talents/count?suggest=true&governorate=Aswan&category=VOICE_OVER&gender=MALE&ageMin=60&skills=Swimming&skills=Fencing&skills=Riding&skills=Juggling&skills=Singing&languages=French&languages=English&languages=German&dialects=SAIDI&dialects=EGYPTIAN&dialects=BEDOUIN&heightMin=195&build=BROAD&hairColor=BLONDE&freeFrom=${freeFrom}&hasReel=true`,
    ],
  ];

  it.each(cases)(
    `answers "%s" in under ${BUDGET_MS} ms`,
    async (label, path) => {
      // One warm-up: the first request pays for connections and plans.
      await request(server)
        .get(path)
        .set("Authorization", `Bearer ${token}`)
        .expect(200);
      const ms = await median(path);
      timings.push([label, ms]);
      expect(ms).toBeLessThan(BUDGET_MS);
    },
  );

  it("walks deep pages as fast as the first", async () => {
    let cursor: string | null = null;
    const base =
      "/v1/talents?limit=50&sort=BEST_FIT&includeMaybe=true&heightMin=160";
    for (let page = 0; page < 20; page += 1) {
      const res: { body: { nextCursor: string | null } } = await request(server)
        .get(cursor ? `${base}&cursor=${cursor}` : base)
        .set("Authorization", `Bearer ${token}`)
        .expect(200);
      cursor = res.body.nextCursor;
      expect(cursor).not.toBeNull();
    }
    const ms = await median(`${base}&cursor=${cursor}`);
    timings.push(["page 21, best fit with maybes", ms]);
    expect(ms).toBeLessThan(BUDGET_MS);
  });
});
