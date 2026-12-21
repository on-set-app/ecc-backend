// =============================================================================
// Talent profile phase (B4) — the discover match cap, with READINESS_MATCH_CAP
// on. A talent the role reaches through a profile tab, and ready for none of
// the tabs it reaches, is capped one point under Strong. Ready for any one of
// them lifts the cap. Off (the default) is covered in profile-readiness.spec.
//   - a multi-category role reaches every tab its categories match;
//   - a MODEL role reaches a FASHION_MODEL talent's Modeling tab;
//   - a stored legacy category (DANCER) is read as COMMERCIAL_TALENT by both
//     readiness and the match, so real inputs lift its cap.
// =============================================================================
import type { Server } from "node:http";

import type { Prisma, TalentCategory } from "@prisma/client";
import request from "supertest";

import { MATCH_TIER_STRONG } from "@shared";

import { AppConfigService } from "../../src/config/config.service";
import { R2Service } from "../../src/infra/media/r2.service";
import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

const DAY_MS = 86_400_000;
const CAPPED = MATCH_TIER_STRONG - 1;

describe("integration — readiness match cap on (B4)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let tokens: TokenService;
  let server: Server;
  let phoneSeq = 0;
  let keySeq = 0;

  beforeAll(async () => {
    const config = AppConfigService.fromProcessEnv({
      ...process.env,
      READINESS_MATCH_CAP: "on",
    });
    ctx = await createTestApp((b) =>
      b.overrideProvider(AppConfigService).useValue(config),
    );
    prisma = ctx.app.get(PrismaService);
    tokens = ctx.app.get(TokenService);
    server = ctx.app.getHttpServer() as Server;
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    jest.spyOn(R2Service.prototype, "headObject").mockResolvedValue({
      exists: true,
      contentLength: 1024,
      contentType: "image/jpeg",
    });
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

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function makeUser(role: "TALENT" | "PRODUCER") {
    phoneSeq += 1;
    const user = await prisma.user.create({
      data: {
        phone: `+2018${String(phoneSeq).padStart(8, "0")}`,
        role,
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    const token = (await tokens.issuePair({ userId: user.id, role }))
      .accessToken;
    return { userId: user.id, token };
  }

  async function makeTalent(
    data: Partial<Prisma.TalentProfileUncheckedCreateInput>,
  ) {
    const user = await makeUser("TALENT");
    const talent = await prisma.talentProfile.create({
      data: {
        userId: user.userId,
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
        ...data,
      },
    });
    return { ...user, talentId: talent.id };
  }

  /** A published project with one open role carrying `categories`. */
  async function makeRole(categories: TalentCategory[]): Promise<string> {
    const user = await makeUser("PRODUCER");
    const producer = await prisma.producerProfile.create({
      data: {
        userId: user.userId,
        companyName: "Mizan",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified: true,
      },
    });
    const project = await prisma.project.create({
      data: {
        producerId: producer.id,
        title: "Cairo Nights",
        type: "FILM",
        description: "A feature film shooting in Cairo next spring.",
        city: "Cairo",
        governorate: "Cairo",
        status: "PUBLISHED",
        rolesFrozen: true,
        applyDeadline: new Date(Date.now() + 14 * DAY_MS),
        shootStart: new Date(Date.now() + 20 * DAY_MS),
        shootEnd: new Date(Date.now() + 30 * DAY_MS),
      },
    });
    const role = await prisma.role.create({
      data: {
        projectId: project.id,
        title: "Lead",
        category: categories[0]!,
        categories,
        headcount: 1,
        gender: "FEMALE",
        payStatus: "PAID",
        payAmountEgp: 5000,
        description: "A role.",
      },
    });
    return role.id;
  }

  async function matchPct(token: string, roleId: string): Promise<number> {
    const res = await request(server)
      .get(`/v1/discover/roles/${roleId}`)
      .set(auth(token))
      .expect(200);
    return res.body.matchPct as number;
  }

  const setReadyTabs = (
    talentId: string,
    readyTabs: ("ACTING" | "COMMERCIAL" | "MODELING")[],
  ) =>
    prisma.talentProfile.update({
      where: { id: talentId },
      data: { readyTabs },
    });

  it("caps a multi-category role until the talent is ready for any tab it reaches", async () => {
    const roleId = await makeRole(["ACTOR", "FASHION_MODEL"]);
    const both = await makeTalent({ categories: ["ACTOR", "FASHION_MODEL"] });
    expect(await matchPct(both.token, roleId)).toBe(CAPPED);
    // Ready for Modeling only: the role reaches it, so no cap.
    await setReadyTabs(both.talentId, ["MODELING"]);
    expect(await matchPct(both.token, roleId)).toBeGreaterThanOrEqual(
      MATCH_TIER_STRONG,
    );

    // A talent the role reaches through Acting alone.
    const actor = await makeTalent({ categories: ["ACTOR"] });
    expect(await matchPct(actor.token, roleId)).toBe(CAPPED);
    // Ready for a tab the role does not reach (Commercial) is not enough.
    await setReadyTabs(actor.talentId, ["COMMERCIAL"]);
    expect(await matchPct(actor.token, roleId)).toBe(CAPPED);
    await setReadyTabs(actor.talentId, ["ACTING"]);
    expect(await matchPct(actor.token, roleId)).toBeGreaterThanOrEqual(
      MATCH_TIER_STRONG,
    );
  });

  it("reaches a FASHION_MODEL talent's Modeling tab from a MODEL role", async () => {
    const roleId = await makeRole(["MODEL"]);
    const t = await makeTalent({ categories: ["FASHION_MODEL"] });
    expect(await matchPct(t.token, roleId)).toBe(CAPPED);
    await setReadyTabs(t.talentId, ["MODELING"]);
    expect(await matchPct(t.token, roleId)).toBeGreaterThanOrEqual(
      MATCH_TIER_STRONG,
    );
  });

  it("reads a stored legacy category the same way in readiness and the match", async () => {
    const roleId = await makeRole(["COMMERCIAL_TALENT"]);
    const saved = "2026-11-01T00:00:00.000Z";
    const t = await makeTalent({
      categories: ["DANCER"],
      sectionsSavedAt: {
        lookChanges: saved,
        recentBrands: saved,
        notOpenTo: saved,
      },
    });
    expect(await matchPct(t.token, roleId)).toBe(CAPPED);

    // Real inputs: the third NATURAL photo readies Commercial.
    for (let i = 0; i < 3; i += 1) {
      keySeq += 1;
      await request(server)
        .post("/v1/media")
        .set(auth(t.token))
        .send({
          key: `talent/${t.talentId}/image/b4-cap-${keySeq}.jpg`,
          kind: "IMAGE",
          shotType: "NATURAL",
        })
        .expect(201);
    }
    const row = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: t.talentId },
      select: { readyTabs: true },
    });
    expect(row.readyTabs).toEqual(["COMMERCIAL"]);
    expect(await matchPct(t.token, roleId)).toBeGreaterThanOrEqual(
      MATCH_TIER_STRONG,
    );
  });

  it("never caps a role whose categories open no tab", async () => {
    const roleId = await makeRole(["CONTENT_CREATOR"]);
    const t = await makeTalent({ categories: ["CONTENT_CREATOR"] });
    expect(await matchPct(t.token, roleId)).toBeGreaterThanOrEqual(
      MATCH_TIER_STRONG,
    );
  });
});
