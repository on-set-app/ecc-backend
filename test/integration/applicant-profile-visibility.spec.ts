// =============================================================================
// Round 4 (owner testing, 2026-12-17) — "This profile doesn't exist or was
// removed." for an applicant who exists.
// -----------------------------------------------------------------------------
// An APPLICATIONS_ONLY talent may apply (only HIDDEN may not), so they show
// in the producer's applicant list. Opening their profile went through a
// single-profile read that refused every non-PUBLIC profile, and the app
// showed the 404 as a missing profile. The visibility matrix (docs/mvp-plan.md)
// shows an APPLICATIONS_ONLY talent to the producer they applied to, and any
// talent to a producer holding an accepted booking. Nobody else's view moves.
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

  it("shows an APPLICATIONS_ONLY applicant to the producer they applied to, on both profile routes", async () => {
    const producer = await makeProducer();
    const talent = await makeTalent("APPLICATIONS_ONLY");
    await apply(talent.talentId, await makeRole(producer.producerId));

    const res = await read(talent.talentId, producer.token).expect(200);
    expect(res.body.id).toBe(talent.talentId);
    // Contact still waits for an accepted booking.
    expect(res.body.socialLinks).toEqual([]);
    await readPublic(talent.talentId, producer.token).expect(200);
  });

  it("still hides that applicant (404) from another producer, other talents and anonymous readers", async () => {
    const producer = await makeProducer();
    const other = await makeProducer();
    const otherTalent = await makeTalent("PUBLIC");
    const talent = await makeTalent("APPLICATIONS_ONLY");
    await apply(talent.talentId, await makeRole(producer.producerId));

    await read(talent.talentId, other.token).expect(404);
    await read(talent.talentId, otherTalent.token).expect(404);
    await read(talent.talentId).expect(404);
    await readPublic(talent.talentId).expect(404);
  });

  it("hides it again (404) once the talent withdrew their only application", async () => {
    const producer = await makeProducer();
    const talent = await makeTalent("APPLICATIONS_ONLY");
    await apply(
      talent.talentId,
      await makeRole(producer.producerId),
      "WITHDRAWN",
    );

    await read(talent.talentId, producer.token).expect(404);
  });

  it("shows a HIDDEN talent only to a producer holding an accepted booking, with contact", async () => {
    const producer = await makeProducer();
    const talent = await makeTalent("HIDDEN");
    const roleId = await makeRole(producer.producerId);
    const application = await apply(talent.talentId, roleId);

    // Applied, no booking: HIDDEN stays hidden.
    await read(talent.talentId, producer.token).expect(404);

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

  it("never lifts a block or a moderation hide", async () => {
    const producer = await makeProducer();
    const talent = await makeTalent("APPLICATIONS_ONLY");
    await apply(talent.talentId, await makeRole(producer.producerId));

    await prisma.talentProfile.update({
      where: { id: talent.talentId },
      data: { blockedProducers: [producer.producerId] },
    });
    await read(talent.talentId, producer.token).expect(404);

    await prisma.talentProfile.update({
      where: { id: talent.talentId },
      data: {
        blockedProducers: [],
        hiddenAt: new Date(),
        hiddenReason: "Spam",
      },
    });
    await read(talent.talentId, producer.token).expect(404);
  });
});
