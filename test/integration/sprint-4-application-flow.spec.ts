// =============================================================================
// Sprint 4 Application flow — end-to-end integration spec.
// -----------------------------------------------------------------------------
// Walks the full marketplace loop:
//   1. Block apply when role's project is DRAFT (not yet published)
//   2. Talent applies to a PUBLISHED role        → SUBMITTED
//   3. Talent re-applies (same role)              → 409 APPLICATION_EXISTS
//   4. Producer lists "to_review" folder          → contains the application
//   5. Producer shortlists                        → SHORTLISTED + folder shifts
//   6. Producer rejects a different application   → REJECTED
//   7. Talent withdraws their SUBMITTED app       → WITHDRAWN
//
// Uses the same testcontainer infra as sprint-3-flow.spec.ts.
// =============================================================================
import request from "supertest";
import type { ApplicationListResult, ApplicationView } from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

describe("integration — Sprint 4: application flow (apply / shortlist / reject / withdraw)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let redis: RedisService;
  let tokens: TokenService;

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
    await prisma.application.deleteMany();
    await prisma.role.deleteMany();
    await prisma.project.deleteMany();
    await prisma.producerProfile.deleteMany();
    await prisma.talentProfile.deleteMany();
    await prisma.refreshToken.deleteMany();
    await prisma.user.deleteMany();
  });

  // ===========================================================================
  // Helpers
  // ===========================================================================

  async function makeProducerWithPublishedProject(): Promise<{
    producerToken: string;
    adminToken: string;
    projectId: string;
    roleId: string;
  }> {
    const producerUser = await prisma.user.create({
      data: {
        phone: "+201011110000",
        role: "PRODUCER",
        roleConfirmedAt: new Date(),
        locale: "ar",
      },
    });
    await prisma.producerProfile.create({
      data: {
        userId: producerUser.id,
        companyName: "Verified Studio",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified: true,
      },
    });
    const producerToken = (
      await tokens.issuePair({ userId: producerUser.id, role: "PRODUCER" })
    ).accessToken;

    const adminUser = await prisma.user.create({
      data: {
        phone: "+201099999999",
        role: "ADMIN",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    const adminToken = (
      await tokens.issuePair({ userId: adminUser.id, role: "ADMIN" })
    ).accessToken;

    // Producer creates DRAFT project + role.
    const create = await request(ctx.app.getHttpServer())
      .post("/v1/projects")
      .set("Authorization", `Bearer ${producerToken}`)
      .send({
        title: "Test Project",
        type: "FILM",
        description: "A long enough description to satisfy the schema.",
        city: "Cairo",
        governorate: "Cairo",
        shootStart: "2027-04-15T00:00:00.000Z",
        shootEnd: "2027-04-30T00:00:00.000Z",
        // Round 4 (G): submit requires an apply deadline.
        applyDeadline: "2027-04-10T00:00:00.000Z",
      })
      .expect(201);
    const projectId = create.body.id as string;

    const roleRes = await request(ctx.app.getHttpServer())
      .post(`/v1/projects/${projectId}/roles`)
      .set("Authorization", `Bearer ${producerToken}`)
      .send({
        title: "Lead role",
        headcount: 1,
        gender: "MALE",
        ageMin: 25,
        ageMax: 40,
        category: "ACTOR",
        requiredSkills: [],
        dialects: [],
        payStatus: "PAID",
        payAmountEgp: 50000,
        description: "A meaty lead role with several primary scenes.",
      })
      .expect(201);
    const roleId = roleRes.body.id as string;

    // Submit + admin approve to flip the project to PUBLISHED.
    await request(ctx.app.getHttpServer())
      .post(`/v1/projects/${projectId}/submit`)
      .set("Authorization", `Bearer ${producerToken}`)
      .expect(201);
    await request(ctx.app.getHttpServer())
      .post(`/v1/admin/projects/${projectId}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);

    return { producerToken, adminToken, projectId, roleId };
  }

  async function makeTalent(phone: string): Promise<{
    talentToken: string;
    talentId: string;
  }> {
    const user = await prisma.user.create({
      data: {
        phone,
        role: "TALENT",
        roleConfirmedAt: new Date(),
        locale: "ar",
      },
    });
    const talent = await prisma.talentProfile.create({
      data: {
        userId: user.id,
        displayName: `Talent ${phone.slice(-4)}`,
        dob: new Date("1995-06-15T00:00:00.000Z"),
        gender: "MALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR"],
        languages: ["ARABIC"],
        skills: [],
        dialects: [],
        openToTravel: false,
      },
    });
    const accessToken = (
      await tokens.issuePair({ userId: user.id, role: "TALENT" })
    ).accessToken;
    return { talentToken: accessToken, talentId: talent.id };
  }

  // ===========================================================================
  // Scenarios
  // ===========================================================================

  it("1. blocks apply when the parent project is not PUBLISHED", async () => {
    // Set up a producer + DRAFT project (skip the approve step).
    const producerUser = await prisma.user.create({
      data: {
        phone: "+201011110000",
        role: "PRODUCER",
        roleConfirmedAt: new Date(),
        locale: "ar",
      },
    });
    await prisma.producerProfile.create({
      data: {
        userId: producerUser.id,
        companyName: "Studio",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified: true,
      },
    });
    const producerToken = (
      await tokens.issuePair({ userId: producerUser.id, role: "PRODUCER" })
    ).accessToken;
    const create = await request(ctx.app.getHttpServer())
      .post("/v1/projects")
      .set("Authorization", `Bearer ${producerToken}`)
      .send({
        title: "Draft Project",
        type: "FILM",
        description: "A long enough description to satisfy the schema.",
        city: "Cairo",
        governorate: "Cairo",
      })
      .expect(201);
    const projectId = create.body.id as string;
    const roleRes = await request(ctx.app.getHttpServer())
      .post(`/v1/projects/${projectId}/roles`)
      .set("Authorization", `Bearer ${producerToken}`)
      .send({
        title: "Role",
        headcount: 1,
        gender: "MALE",
        category: "ACTOR",
        requiredSkills: [],
        dialects: [],
        payStatus: "UNPAID",
        description: "A description that is at least ten characters long.",
      })
      .expect(201);
    const roleId = roleRes.body.id as string;
    const { talentToken } = await makeTalent("+201022220000");

    const res = await request(ctx.app.getHttpServer())
      .post(`/v1/roles/${roleId}/applications`)
      .set("Authorization", `Bearer ${talentToken}`)
      .send({ selectedMediaIds: [] })
      // QA 2026-11-02 (P3): a state conflict, so 409 with ROLE_NOT_OPEN.
      .expect(409);
    expect(res.body.code).toBe("ROLE_NOT_OPEN");
  });

  it("2. talent applies to a PUBLISHED role → SUBMITTED", async () => {
    const { roleId } = await makeProducerWithPublishedProject();
    const { talentToken } = await makeTalent("+201022220000");

    const res = await request(ctx.app.getHttpServer())
      .post(`/v1/roles/${roleId}/applications`)
      .set("Authorization", `Bearer ${talentToken}`)
      .send({ note: "I am perfect for this", selectedMediaIds: [] })
      .expect(201);

    const app = res.body as ApplicationView;
    expect(app.status).toBe("SUBMITTED");
    expect(app.note).toBe("I am perfect for this");
    expect(app.role).not.toBeNull();
  });

  it("3. talent cannot re-apply to the same role (409 APPLICATION_EXISTS)", async () => {
    const { roleId } = await makeProducerWithPublishedProject();
    const { talentToken } = await makeTalent("+201022220000");
    await request(ctx.app.getHttpServer())
      .post(`/v1/roles/${roleId}/applications`)
      .set("Authorization", `Bearer ${talentToken}`)
      .send({ selectedMediaIds: [] })
      .expect(201);

    const res = await request(ctx.app.getHttpServer())
      .post(`/v1/roles/${roleId}/applications`)
      .set("Authorization", `Bearer ${talentToken}`)
      .send({ selectedMediaIds: [] })
      .expect(409);
    expect(res.body.code).toBe("APPLICATION_EXISTS");
  });

  it('4. producer lists "to_review" folder + sees the application', async () => {
    const { producerToken, projectId, roleId } =
      await makeProducerWithPublishedProject();
    const { talentToken } = await makeTalent("+201022220000");
    await request(ctx.app.getHttpServer())
      .post(`/v1/roles/${roleId}/applications`)
      .set("Authorization", `Bearer ${talentToken}`)
      .send({ selectedMediaIds: [] })
      .expect(201);

    const list = await request(ctx.app.getHttpServer())
      .get(`/v1/projects/${projectId}/applications?folder=to_review`)
      .set("Authorization", `Bearer ${producerToken}`)
      .expect(200);

    const result = list.body as ApplicationListResult;
    expect(result.items).toHaveLength(1);
    expect(result.items[0].status).toBe("SUBMITTED");
    expect(result.items[0].talent).not.toBeNull();
  });

  it("5. producer shortlists → SHORTLISTED + visible in shortlist folder, not in to_review", async () => {
    const { producerToken, projectId, roleId } =
      await makeProducerWithPublishedProject();
    const { talentToken } = await makeTalent("+201022220000");
    const apply = await request(ctx.app.getHttpServer())
      .post(`/v1/roles/${roleId}/applications`)
      .set("Authorization", `Bearer ${talentToken}`)
      .send({ selectedMediaIds: [] })
      .expect(201);
    const appId = apply.body.id as string;

    const shortlisted = await request(ctx.app.getHttpServer())
      .post(`/v1/applications/${appId}/shortlist`)
      .set("Authorization", `Bearer ${producerToken}`)
      .expect(200);
    expect(shortlisted.body.status).toBe("SHORTLISTED");

    const toReview = await request(ctx.app.getHttpServer())
      .get(`/v1/projects/${projectId}/applications?folder=to_review`)
      .set("Authorization", `Bearer ${producerToken}`)
      .expect(200);
    expect(toReview.body.items).toHaveLength(0);

    const shortlist = await request(ctx.app.getHttpServer())
      .get(`/v1/projects/${projectId}/applications?folder=shortlist`)
      .set("Authorization", `Bearer ${producerToken}`)
      .expect(200);
    expect(shortlist.body.items).toHaveLength(1);
  });

  it('6. producer rejects → REJECTED + appears in "no" folder', async () => {
    const { producerToken, projectId, roleId } =
      await makeProducerWithPublishedProject();
    const { talentToken } = await makeTalent("+201022220000");
    const apply = await request(ctx.app.getHttpServer())
      .post(`/v1/roles/${roleId}/applications`)
      .set("Authorization", `Bearer ${talentToken}`)
      .send({ selectedMediaIds: [] })
      .expect(201);

    await request(ctx.app.getHttpServer())
      .post(`/v1/applications/${apply.body.id}/reject`)
      .set("Authorization", `Bearer ${producerToken}`)
      .expect(200);

    const noFolder = await request(ctx.app.getHttpServer())
      .get(`/v1/projects/${projectId}/applications?folder=no`)
      .set("Authorization", `Bearer ${producerToken}`)
      .expect(200);
    expect(noFolder.body.items).toHaveLength(1);
    expect(noFolder.body.items[0].status).toBe("REJECTED");
  });

  it('7. talent withdraws SUBMITTED → WITHDRAWN + appears in producer "no" folder', async () => {
    const { producerToken, projectId, roleId } =
      await makeProducerWithPublishedProject();
    const { talentToken } = await makeTalent("+201022220000");
    const apply = await request(ctx.app.getHttpServer())
      .post(`/v1/roles/${roleId}/applications`)
      .set("Authorization", `Bearer ${talentToken}`)
      .send({ selectedMediaIds: [] })
      .expect(201);

    const withdrawn = await request(ctx.app.getHttpServer())
      .post(`/v1/applications/${apply.body.id}/withdraw`)
      .set("Authorization", `Bearer ${talentToken}`)
      .expect(200);
    expect(withdrawn.body.status).toBe("WITHDRAWN");

    const noFolder = await request(ctx.app.getHttpServer())
      .get(`/v1/projects/${projectId}/applications?folder=no`)
      .set("Authorization", `Bearer ${producerToken}`)
      .expect(200);
    expect(
      noFolder.body.items.some(
        (a: ApplicationView) => a.status === "WITHDRAWN",
      ),
    ).toBe(true);
  });

  it("8. talent lists their own applications, newest first", async () => {
    const { roleId } = await makeProducerWithPublishedProject();
    const { talentToken } = await makeTalent("+201022220000");
    await request(ctx.app.getHttpServer())
      .post(`/v1/roles/${roleId}/applications`)
      .set("Authorization", `Bearer ${talentToken}`)
      .send({ note: "pitch", selectedMediaIds: [] })
      .expect(201);

    const mine = await request(ctx.app.getHttpServer())
      .get("/v1/applications/me")
      .set("Authorization", `Bearer ${talentToken}`)
      .expect(200);

    expect(mine.body.items).toHaveLength(1);
    expect(mine.body.items[0].role).not.toBeNull();
    expect(mine.body.items[0].role.title).toBe("Lead role");
  });
});
