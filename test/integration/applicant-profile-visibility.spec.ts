// =============================================================================
// Round 4 (owner testing, 2026-12-17) — "This profile doesn't exist or was
// removed." for an applicant who exists.
// -----------------------------------------------------------------------------
// An APPLICATIONS_ONLY talent may apply (only HIDDEN may not), so they show
// in the producer's applicant list. Opening their profile went through a
// single-profile read that refused every non-PUBLIC profile, and the app
// showed the 404 as a missing profile. A producer now sees a talent who has a
// live (not withdrawn) application with them, whatever the visibility, and
// any talent they hold an accepted booking with (docs/mvp-plan.md). When a
// producer may not, a read by id answers 404 TALENT_PROFILE_UNAVAILABLE — one
// neutral code for a block, a moderation hide or the talent's visibility —
// and 404 NOT_FOUND stays for a missing or deleted id. Nobody else's view
// moves.
// =============================================================================
import request from "supertest";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

describe("integration — a producer opens an applicant's profile", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let redis: RedisService;
  let tokens: TokenService;
  let phoneSeq = 0;

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    redis = ctx.app.get(RedisService);
    tokens = ctx.app.get(TokenService);
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    await redis.getClient().flushdb();
    await prisma.notification.deleteMany();
    await prisma.booking.deleteMany();
    await prisma.application.deleteMany();
    await prisma.role.deleteMany();
    await prisma.project.deleteMany();
    await prisma.producerProfile.deleteMany();
    await prisma.talentProfile.deleteMany();
    await prisma.refreshToken.deleteMany();
    await prisma.user.deleteMany();
  });

  const http = () => request(ctx.app.getHttpServer());
  const nextPhone = () => `+2010977${String(++phoneSeq).padStart(5, "0")}`;

  async function makeUser(role: "PRODUCER" | "TALENT") {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        role,
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    const pair = await tokens.issuePair({ userId: user.id, role });
    return { userId: user.id, token: pair.accessToken };
  }

  async function makeProducer() {
    const user = await makeUser("PRODUCER");
    const producer = await prisma.producerProfile.create({
      data: {
        userId: user.userId,
        companyName: "Nile Studio",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified: true,
        canSearchTalent: true,
      },
    });
    return { ...user, producerId: producer.id };
  }

  async function makeTalent(
    visibility: "PUBLIC" | "APPLICATIONS_ONLY" | "HIDDEN",
  ) {
    const user = await makeUser("TALENT");
    const talent = await prisma.talentProfile.create({
      data: {
        userId: user.userId,
        displayName: "Talent One",
        dob: new Date("1998-05-05T00:00:00.000Z"),
        gender: "FEMALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR"],
        languages: [],
        skills: [],
        dialects: [],
        visibility,
        socialLinks: [
          { platform: "INSTAGRAM", url: "https://instagram.com/talent.one" },
        ],
      },
    });
    return { ...user, talentId: talent.id };
  }

  async function makeRole(producerId: string) {
    const project = await prisma.project.create({
      data: {
        producerId,
        title: "Cairo Nights",
        type: "FILM",
        description: "A feature film shooting in Cairo next spring.",
        city: "Cairo",
        governorate: "Cairo",
        status: "PUBLISHED",
        rolesFrozen: true,
        applyDeadline: new Date(Date.now() + 14 * 86_400_000),
        moderatedBy: "admin-user-id",
        moderatedAt: new Date(),
        roles: {
          create: {
            title: "Lead",
            category: "ACTOR",
            categories: ["ACTOR"],
            headcount: 1,
            gender: "FEMALE",
            payStatus: "PAID",
            payAmountEgp: 5000,
            description: "The lead role.",
          },
        },
      },
      include: { roles: true },
    });
    return project.roles[0].id;
  }

  async function apply(
    talentId: string,
    roleId: string,
    status: "SUBMITTED" | "WITHDRAWN" | "BOOKED" = "SUBMITTED",
  ) {
    return prisma.application.create({
      data: { talentId, roleId, selectedMediaIds: [], status },
    });
  }

  const read = (talentId: string, token?: string) => {
    const call = http().get(`/v1/talents/${talentId}`);
    return token ? call.set("Authorization", `Bearer ${token}`) : call;
  };
  const readPublic = (talentId: string, token?: string) => {
    const call = http().get(`/v1/public/talents/${talentId}`);
    return token ? call.set("Authorization", `Bearer ${token}`) : call;
  };

  async function expectUnavailable(call: request.Test) {
    const res = await call.expect(404);
    expect(res.body.code).toBe("TALENT_PROFILE_UNAVAILABLE");
    return res;
  }
  async function expectNotFound(call: request.Test) {
    const res = await call.expect(404);
    expect(res.body.code).toBe("NOT_FOUND");
    return res;
  }

  it("shows an APPLICATIONS_ONLY applicant to the producer they applied to, on both profile routes", async () => {
    const producer = await makeProducer();
    const talent = await makeTalent("APPLICATIONS_ONLY");
    await apply(talent.talentId, await makeRole(producer.producerId));

    const res = await read(talent.talentId, producer.token).expect(200);
    expect(res.body.id).toBe(talent.talentId);
    // Contact still waits for an accepted booking.
    expect(res.body.socialLinks).toEqual([]);
    await readPublic(talent.talentId, producer.token).expect(200);
    await http()
      .get(`/v1/public/talents/${talent.talentId}/credits`)
      .set("Authorization", `Bearer ${producer.token}`)
      .expect(200);
  });

  it("still hides that applicant from another producer (UNAVAILABLE), other talents and anonymous readers (NOT_FOUND)", async () => {
    const producer = await makeProducer();
    const other = await makeProducer();
    const otherTalent = await makeTalent("PUBLIC");
    const talent = await makeTalent("APPLICATIONS_ONLY");
    await apply(talent.talentId, await makeRole(producer.producerId));

    await expectUnavailable(read(talent.talentId, other.token));
    await expectUnavailable(readPublic(talent.talentId, other.token));
    await expectUnavailable(
      http()
        .get(`/v1/public/talents/${talent.talentId}/credits`)
        .set("Authorization", `Bearer ${other.token}`),
    );
    await expectNotFound(read(talent.talentId, otherTalent.token));
    await expectNotFound(read(talent.talentId));
    await expectNotFound(readPublic(talent.talentId));
  });

  it("answers UNAVAILABLE once the talent withdrew their only application", async () => {
    const producer = await makeProducer();
    const talent = await makeTalent("APPLICATIONS_ONLY");
    await apply(
      talent.talentId,
      await makeRole(producer.producerId),
      "WITHDRAWN",
    );

    await expectUnavailable(read(talent.talentId, producer.token));
  });

  it("answers NOT_FOUND for an unknown or deleted id", async () => {
    const producer = await makeProducer();
    const talent = await makeTalent("PUBLIC");
    await apply(talent.talentId, await makeRole(producer.producerId));

    await expectNotFound(read("ckunknowntalentid000000000", producer.token));
    await prisma.talentProfile.update({
      where: { id: talent.talentId },
      data: { deletedAt: new Date() },
    });
    await expectNotFound(read(talent.talentId, producer.token));
    await expectNotFound(readPublic(talent.talentId, producer.token));
  });

  it("shows a talent who went HIDDEN after applying to that producer, contact still masked", async () => {
    const producer = await makeProducer();
    const talent = await makeTalent("PUBLIC");
    await apply(talent.talentId, await makeRole(producer.producerId));
    await prisma.talentProfile.update({
      where: { id: talent.talentId },
      data: { visibility: "HIDDEN" },
    });

    const res = await readPublic(talent.talentId, producer.token).expect(200);
    expect(res.body.socialLinks).toEqual([]);
    // Discover: a producer who only saw them in search.
    const other = await makeProducer();
    await expectUnavailable(read(talent.talentId, other.token));
  });

  it("shows a HIDDEN talent to a producer holding an accepted booking, with contact", async () => {
    const producer = await makeProducer();
    const talent = await makeTalent("HIDDEN");
    const roleId = await makeRole(producer.producerId);
    const application = await apply(talent.talentId, roleId, "WITHDRAWN");

    // Withdrawn, no booking: HIDDEN stays hidden.
    await expectUnavailable(read(talent.talentId, producer.token));

    await prisma.application.update({
      where: { id: application.id },
      data: { status: "BOOKED" },
    });
    await prisma.booking.create({
      data: {
        applicationId: application.id,
        roleId,
        talentId: talent.talentId,
        producerId: producer.producerId,
        agreedPayStatus: "PAID",
        status: "ACCEPTED",
      },
    });
    const res = await read(talent.talentId, producer.token).expect(200);
    expect(res.body.socialLinks).toHaveLength(1);
  });

  it("never lifts a block or a moderation hide, and answers both alike", async () => {
    const producer = await makeProducer();
    const talent = await makeTalent("APPLICATIONS_ONLY");
    await apply(talent.talentId, await makeRole(producer.producerId));

    await prisma.talentProfile.update({
      where: { id: talent.talentId },
      data: { blockedProducers: [producer.producerId] },
    });
    const blocked = await expectUnavailable(
      read(talent.talentId, producer.token),
    );

    await prisma.talentProfile.update({
      where: { id: talent.talentId },
      data: {
        blockedProducers: [],
        hiddenAt: new Date(),
        hiddenReason: "Spam",
      },
    });
    const hidden = await expectUnavailable(
      read(talent.talentId, producer.token),
    );
    // Neutral: the producer can't tell a block from a moderation hide.
    const neutral = (body: Record<string, unknown>) => {
      const { requestId: _r, timestamp: _t, ...rest } = body;
      return rest;
    };
    expect(neutral(blocked.body)).toEqual(neutral(hidden.body));
    expect(JSON.stringify(blocked.body)).not.toMatch(/block/i);
  });

  it("keeps a share-slug read neutral: NOT_FOUND, never UNAVAILABLE", async () => {
    const producer = await makeProducer();
    const talent = await makeTalent("PUBLIC");
    await apply(talent.talentId, await makeRole(producer.producerId));
    await prisma.talentProfile.update({
      where: { id: talent.talentId },
      data: { slug: "talent-one", blockedProducers: [producer.producerId] },
    });

    await expectNotFound(
      http()
        .get("/v1/public/talents/by-slug/talent-one")
        .set("Authorization", `Bearer ${producer.token}`),
    );
  });
});
