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
        // Round 4 (G): a first approval re-checks the deadline.
        applyDeadline: new Date(Date.now() + 14 * 86_400_000),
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

  it("a hidden talent leaves search and public profiles but sees the hide on /talents/me", async () => {
    const producer = await makeProducer();
    const talent = await makeTalent();
    const search = async () =>
      (
        await http()
          .get("/v1/talents")
          .set("Authorization", `Bearer ${producer.token}`)
          .expect(200)
      ).body.items.map((t: { id: string }) => t.id);
    expect(await search()).toContain(talent.talentId);

    await prisma.talentProfile.update({
      where: { id: talent.talentId },
      data: HIDE,
    });

    expect(await search()).not.toContain(talent.talentId);
    await http().get(`/v1/public/talents/${talent.talentId}`).expect(404);
    await http()
      .get(`/v1/talents/${talent.talentId}`)
      .set("Authorization", `Bearer ${producer.token}`)
      .expect(404);

    const me = await http()
      .get("/v1/talents/me")
      .set("Authorization", `Bearer ${talent.token}`)
      .expect(200);
    expect(me.body.hiddenAt).not.toBeNull();
    expect(me.body.hiddenReason).toBe("Asks for a fee");
  });

  it("an owner cannot flip their visibility while hidden", async () => {
    const talent = await makeTalent();
    await prisma.talentProfile.update({
      where: { id: talent.talentId },
      data: { ...HIDE, visibility: "HIDDEN" },
    });

    const res = await http()
      .patch("/v1/talents/me/privacy")
      .set("Authorization", `Bearer ${talent.token}`)
      .send({ visibility: "PUBLIC" });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("CONTENT_HIDDEN_BY_MODERATION");
    const row = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: talent.talentId },
    });
    expect(row.visibility).toBe("HIDDEN");

    // Other privacy settings stay editable.
    await http()
      .patch("/v1/talents/me/privacy")
      .set("Authorization", `Bearer ${talent.token}`)
      .send({ hideAge: true })
      .expect(200);
  });

  it("a public talent profile shows no hidden state; only the owner sees it", async () => {
    const talent = await makeTalent();
    const pub = await http()
      .get(`/v1/public/talents/${talent.talentId}`)
      .expect(200);
    // N-6 allow-list: owner-only keys are absent, not null, off the owner.
    expect(pub.body).not.toHaveProperty("hiddenAt");
    expect(pub.body).not.toHaveProperty("hiddenReason");
    expect(pub.body.missingItems).toEqual([]);
  });

  it("the producer sees their hidden project marked, without the admin id", async () => {
    const producer = await makeProducer();
    const { projectId } = await makeProject(producer.producerId);
    await prisma.project.update({ where: { id: projectId }, data: HIDE });

    const one = await http()
      .get(`/v1/projects/${projectId}`)
      .set("Authorization", `Bearer ${producer.token}`)
      .expect(200);
    expect(one.body.hiddenAt).not.toBeNull();
    expect(one.body.hiddenReason).toBe("Asks for a fee");
    expect(one.body.moderatedBy).toBeNull();
    expect(one.body.moderatedAt).not.toBeNull();

    const mine = await http()
      .get("/v1/projects/me")
      .set("Authorization", `Bearer ${producer.token}`)
      .expect(200);
    const rows = (mine.body.items ?? mine.body) as Array<{
      id: string;
      hiddenAt: string | null;
      moderatedBy: string | null;
    }>;
    const row = rows.find((p) => p.id === projectId);
    expect(row?.hiddenAt).not.toBeNull();
    expect(row?.moderatedBy).toBeNull();
  });

  it("the admin still sees who moderated a project", async () => {
    const admin = await makeUser("ADMIN");
    const producer = await makeProducer();
    const { projectId } = await makeProject(producer.producerId);
    const res = await http()
      .get("/v1/admin/projects")
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    const row = (res.body as Array<{ id: string; moderatedBy: string }>).find(
      (p) => p.id === projectId,
    );
    expect(row?.moderatedBy).toBe("admin-user-id");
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
  // ===========================================================================
  // Account lifecycle (lifecycle slice) meets moderation's admin users
  // ===========================================================================

  it("a suspended account cannot delete itself, and the admin page keeps showing the suspension", async () => {
    const admin = await makeUser("ADMIN");
    const talent = await makeTalent();
    await http()
      .post(`/v1/admin/users/${talent.userId}/suspend`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({ reason: "Spam" })
      .expect((res) => expect([200, 201]).toContain(res.status));

    const del = await http()
      .delete("/v1/me")
      .set("Authorization", `Bearer ${talent.token}`);
    expect(del.body.code).toBe("ACCOUNT_SUSPENDED");

    const detail = await http()
      .get(`/v1/admin/users/${talent.userId}`)
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    expect(detail.body.user.deletedAt).toBeNull();
    expect(detail.body.user.suspendedAt).not.toBeNull();
    expect(detail.body.user.suspensionReason).toBe("Spam");
  });

  it("delete through the app, then restore: PUBLIC again, a moderation hide and a later suspension survive", async () => {
    const admin = await makeUser("ADMIN");
    const talent = await makeTalent();
    await prisma.talentProfile.update({
      where: { id: talent.talentId },
      data: HIDE,
    });
    await http()
      .delete("/v1/me")
      .set("Authorization", `Bearer ${talent.token}`)
      .expect(204);
    await http()
      .post(`/v1/admin/users/${talent.userId}/suspend`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({ reason: "Spam" })
      .expect((res) => expect([200, 201]).toContain(res.status));

    const deleted = await http()
      .get(`/v1/admin/users/${talent.userId}`)
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    expect(deleted.body.user.deletedAt).not.toBeNull();
    expect(deleted.body.user.suspendedAt).not.toBeNull();

    const restored = await http()
      .post(`/v1/admin/users/${talent.userId}/restore`)
      .set("Authorization", `Bearer ${admin.token}`)
      .expect((res) => expect([200, 201]).toContain(res.status));
    expect(restored.body.deletedAt).toBeNull();
    expect(restored.body.suspendedAt).not.toBeNull();

    const row = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: talent.talentId },
    });
    expect(row.deletedAt).toBeNull();
    expect(row.visibility).toBe("PUBLIC");
    expect(row.hiddenAt).not.toBeNull();
  });
});
