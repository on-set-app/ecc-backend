// =============================================================================
// QA 2026-11-02 — hidden content after the moderation merge.
// -----------------------------------------------------------------------------
// An admin "hide" is a reversible hiddenAt on a project, talent profile or
// producer profile. Every public read must skip a hidden subject (discovery
// feed, role detail, apply, talent search, public profiles, ROLE_MATCHED),
// while the owner still sees it, marked hidden, and cannot flip their own
// visibility to undo it.
// =============================================================================
import request from "supertest";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

describe("integration — hidden content stays out of public reads", () => {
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
    await prisma.roleMatchAlert.deleteMany();
    await prisma.application.deleteMany();
    await prisma.auditLog.deleteMany();
    await prisma.role.deleteMany();
    await prisma.project.deleteMany();
    await prisma.producerProfile.deleteMany();
    await prisma.talentProfile.deleteMany();
    await prisma.refreshToken.deleteMany();
    await prisma.user.deleteMany();
  });

  const http = () => request(ctx.app.getHttpServer());
  const nextPhone = () => `+2010966${String(++phoneSeq).padStart(5, "0")}`;
  const HIDE = { hiddenAt: new Date(), hiddenReason: "Asks for a fee" };

  async function makeUser(role: "ADMIN" | "PRODUCER" | "TALENT") {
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

  async function makeTalent() {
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
      },
    });
    return { ...user, talentId: talent.id };
  }

  async function makeProject(
    producerId: string,
    status: "PUBLISHED" | "PENDING_REVIEW" = "PUBLISHED",
  ) {
    const project = await prisma.project.create({
      data: {
        producerId,
        title: "Cairo Nights",
        type: "FILM",
        description: "A feature film shooting in Cairo next spring.",
        city: "Cairo",
        governorate: "Cairo",
        status,
        rolesFrozen: true,
        moderatedBy: status === "PUBLISHED" ? "admin-user-id" : null,
        moderatedAt: status === "PUBLISHED" ? new Date() : null,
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
    return { projectId: project.id, roleId: project.roles[0].id };
  }

  async function feedIds(token: string): Promise<string[]> {
    const res = await http()
      .get("/v1/discover/roles")
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    return (res.body.items as Array<{ id: string }>).map((r) => r.id);
  }

  it("a hidden project leaves the feed, the role detail and apply", async () => {
    const producer = await makeProducer();
    const talent = await makeTalent();
    const { projectId, roleId } = await makeProject(producer.producerId);
    expect(await feedIds(talent.token)).toContain(roleId);

    await prisma.project.update({ where: { id: projectId }, data: HIDE });

    expect(await feedIds(talent.token)).not.toContain(roleId);
    await http()
      .get(`/v1/discover/roles/${roleId}`)
      .set("Authorization", `Bearer ${talent.token}`)
      .expect(404);
    const apply = await http()
      .post(`/v1/roles/${roleId}/applications`)
      .set("Authorization", `Bearer ${talent.token}`)
      .send({});
    expect(apply.status).toBe(409);
    expect(apply.body.code).toBe("ROLE_NOT_OPEN");
  });

  it("a hidden producer's calls and profile leave public reads", async () => {
    const producer = await makeProducer();
    const talent = await makeTalent();
    const { roleId } = await makeProject(producer.producerId);

    await prisma.producerProfile.update({
      where: { id: producer.producerId },
      data: HIDE,
    });

    expect(await feedIds(talent.token)).not.toContain(roleId);
    await http().get(`/v1/public/producers/${producer.producerId}`).expect(404);
    await http()
      .get(`/v1/producers/${producer.producerId}`)
      .set("Authorization", `Bearer ${talent.token}`)
      .expect(404);
    const apply = await http()
      .post(`/v1/roles/${roleId}/applications`)
      .set("Authorization", `Bearer ${talent.token}`)
      .send({});
    expect(apply.status).toBe(409);
  });

  it("approving a hidden project sends no ROLE_MATCHED", async () => {
    const admin = await makeUser("ADMIN");
    const producer = await makeProducer();
    const talent = await makeTalent();
    const { projectId } = await makeProject(
      producer.producerId,
      "PENDING_REVIEW",
    );
    await prisma.project.update({ where: { id: projectId }, data: HIDE });

    await http()
      .post(`/v1/admin/projects/${projectId}/approve`)
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    // The fan-out runs on the event bus after the approval returns.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(
      await prisma.notification.count({
        where: { userId: talent.userId, type: "ROLE_MATCHED" },
      }),
    ).toBe(0);
  });
});
