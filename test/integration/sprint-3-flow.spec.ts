// =============================================================================
// Sprint 3 end-to-end integration spec.
// -----------------------------------------------------------------------------
// Exercises the full producer wizard → submit → admin approve → talent search
// loop AGAINST a real Postgres + Redis (testcontainers), with a real NestJS
// application bootstrapped via createTestApp().
//
// Coverage map (each numbered scenario maps to a `it()` block below):
//   1. Submit blocked when producer is unverified           → 403
//   2. Submit blocked when project has no role              → 409
//   3. Verified producer + role → submit succeeds (PENDING_REVIEW + rolesFrozen)
//   4. Admin approve → PUBLISHED + canSearchTalent flips    + firstProjectApprovedAt
//   5. Producer with PUBLISHED project → can search talent  → 200
//   6. Different producer with no PUBLISHED project → search → 403
//   7. Admin reject → REJECTED + rejectionReason persisted
//   8. Producer patches REJECTED project → auto-bumps to DRAFT
//
// Why it's in `test/integration/` and not `test/e2e/`: it runs against an
// in-process Nest application + real DB/Redis. Mobile + admin web E2E
// (Playwright through real network) is its own future surface.
// =============================================================================
import request from "supertest";
import type { ProjectView } from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

describe("integration — Sprint 3: submit / approve / reject / search-gate flow", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let redis: RedisService;
  let tokens: TokenService;

  // Two distinct producers for the cross-producer search-gate test.
  // Stored as already-normalized E.164 form (the auth flow's phone
  // normalization is exhaustively covered in auth-flow.spec.ts; this
  // spec doesn't go through the OTP path).
  const NORM_VERIFIED = "+201011112222";
  const NORM_OTHER = "+201033334444";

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
    ctx.email.clear();
    await redis.getClient().flushdb();
    // Hard-clean every Sprint 3 row on the user phones so reruns are stable.
    await prisma.role.deleteMany();
    await prisma.project.deleteMany();
    await prisma.producerProfile.deleteMany();
    await prisma.refreshToken.deleteMany();
    // Clean every user this spec touches — admin + talent are also reused
    // across test cases under fixed phones, so include them in the wipe.
    await prisma.talentProfile.deleteMany();
    await prisma.user.deleteMany();
  });

  // ===========================================================================
  // Helpers
  // ===========================================================================

  /**
   * Mint a producer (verified or not) + return a valid access token. Uses
   * direct DB writes + TokenService.issuePair to skip the OTP dance —
   * authentication is covered exhaustively in auth-flow.spec.ts.
   */
  async function makeProducer(
    phone: string,
    opts: { verified: boolean; canSearchTalent?: boolean } = {
      verified: false,
    },
  ): Promise<{ accessToken: string; userId: string; producerId: string }> {
    const user = await prisma.user.create({
      data: {
        phone,
        role: "PRODUCER",
        roleConfirmedAt: new Date(),
        locale: "ar",
      },
    });
    const producer = await prisma.producerProfile.create({
      data: {
        userId: user.id,
        companyName:
          phone === NORM_VERIFIED ? "Verified Studio" : "Other Studio",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified: opts.verified,
        canSearchTalent: opts.canSearchTalent ?? false,
      },
    });
    const pair = await tokens.issuePair({
      userId: user.id,
      role: "PRODUCER",
    });
    return {
      accessToken: pair.accessToken,
      userId: user.id,
      producerId: producer.id,
    };
  }

  /** Mint an admin user + return a valid access token. */
  async function makeAdmin(): Promise<{ accessToken: string }> {
    const user = await prisma.user.create({
      data: {
        phone: "+201099999999",
        role: "ADMIN",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    const pair = await tokens.issuePair({ userId: user.id, role: "ADMIN" });
    return { accessToken: pair.accessToken };
  }

  /** Mint a talent user (so search-results have something to return). */
  async function makeTalent(): Promise<void> {
    const user = await prisma.user.create({
      data: {
        phone: "+201055556666",
        role: "TALENT",
        roleConfirmedAt: new Date(),
        locale: "ar",
      },
    });
    await prisma.talentProfile.create({
      data: {
        userId: user.id,
        displayName: "Test Talent",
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
  }

  /**
   * Producer-side: create a DRAFT project. Optionally attach a role. Returns
   * the ProjectView.
   */
  async function createDraftWithRole(
    accessToken: string,
    withRole = true,
  ): Promise<ProjectView> {
    const create = await request(ctx.app.getHttpServer())
      .post("/v1/projects")
      .set("Authorization", `Bearer ${accessToken}`)
      .send({
        title: "تجربة أداء",
        type: "FILM",
        description: "وصف للمشروع تجريبي يمتد على عشرة أحرف على الأقل.",
        city: "Cairo",
        governorate: "Cairo",
        shootStart: "2027-04-15T00:00:00.000Z",
        shootEnd: "2027-04-30T00:00:00.000Z",
        // Round 4 (G): submit requires an apply deadline.
        applyDeadline: "2027-04-10T00:00:00.000Z",
      })
      .expect(201);
    const project = create.body as ProjectView;

    if (withRole) {
      await request(ctx.app.getHttpServer())
        .post(`/v1/projects/${project.id}/roles`)
        .set("Authorization", `Bearer ${accessToken}`)
        .send({
          title: "بطل أول",
          headcount: 1,
          gender: "MALE",
          ageMin: 25,
          ageMax: 40,
          category: "ACTOR",
          requiredSkills: [],
          dialects: [],
          payStatus: "PAID",
          payAmountEgp: 50000,
          description: "دور رئيسي محوري للقصة بمشاهد رئيسية متعددة.",
        })
        .expect(201);
    }

    // Re-read so the test sees the role attached.
    const fresh = await request(ctx.app.getHttpServer())
      .get(`/v1/projects/${project.id}`)
      .set("Authorization", `Bearer ${accessToken}`)
      .expect(200);
    return fresh.body as ProjectView;
  }

  // ===========================================================================
  // Scenarios
  // ===========================================================================

  // Round 4 set 2 (owner Q4): an unverified producer may submit; the first
  // approval is what waits for the business verification.
  it("1. lets an unverified producer submit, but holds the first approval (409 PRODUCER_VERIFICATION_REQUIRED)", async () => {
    const { accessToken } = await makeProducer(NORM_VERIFIED, {
      verified: false,
    });
    const { accessToken: adminToken } = await makeAdmin();
    const project = await createDraftWithRole(accessToken);

    const submitted = await request(ctx.app.getHttpServer())
      .post(`/v1/projects/${project.id}/submit`)
      .set("Authorization", `Bearer ${accessToken}`)
      .expect(201);
    expect((submitted.body as ProjectView).status).toBe("PENDING_REVIEW");

    const res = await request(ctx.app.getHttpServer())
      .post(`/v1/admin/projects/${project.id}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(409);
    expect(res.body.code).toBe("PRODUCER_VERIFICATION_REQUIRED");
    expect(res.body.params).toEqual({ state: "NOT_SUBMITTED" });
    const row = await prisma.project.findUniqueOrThrow({
      where: { id: project.id },
    });
    expect(row.status).toBe("PENDING_REVIEW");
    expect(row.firstPublishedAt).toBeNull();
  });

  it("2. blocks submit when the project has no role", async () => {
    const { accessToken } = await makeProducer(NORM_VERIFIED, {
      verified: true,
    });
    const project = await createDraftWithRole(
      accessToken,
      /* withRole */ false,
    );

    const res = await request(ctx.app.getHttpServer())
      .post(`/v1/projects/${project.id}/submit`)
      .set("Authorization", `Bearer ${accessToken}`)
      .expect(409);
    expect(res.body.code).toBe("PROJECT_REQUIRES_ROLE");
  });

  it("3. submits DRAFT → PENDING_REVIEW + freezes roles when verified + has role", async () => {
    const { accessToken } = await makeProducer(NORM_VERIFIED, {
      verified: true,
    });
    const project = await createDraftWithRole(accessToken);
    const before = Date.now();

    const submitted = await request(ctx.app.getHttpServer())
      .post(`/v1/projects/${project.id}/submit`)
      .set("Authorization", `Bearer ${accessToken}`)
      .expect(201);

    const view = submitted.body as ProjectView;
    expect(view.status).toBe("PENDING_REVIEW");
    expect(view.rolesFrozen).toBe(true);
    // Control Room: the review queue waits from the submit.
    const row = await prisma.project.findUniqueOrThrow({
      where: { id: project.id },
    });
    expect(row.submittedAt?.getTime()).toBeGreaterThanOrEqual(before);
  });

  it("4. admin approves PENDING_REVIEW → PUBLISHED + canSearchTalent flips + firstProjectApprovedAt set", async () => {
    const { accessToken: prodToken, producerId } = await makeProducer(
      NORM_VERIFIED,
      { verified: true },
    );
    const { accessToken: adminToken } = await makeAdmin();
    const project = await createDraftWithRole(prodToken);
    await request(ctx.app.getHttpServer())
      .post(`/v1/projects/${project.id}/submit`)
      .set("Authorization", `Bearer ${prodToken}`)
      .expect(201);

    const before = Date.now();
    const approved = await request(ctx.app.getHttpServer())
      .post(`/v1/admin/projects/${project.id}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);
    const after = Date.now();

    const view = approved.body as ProjectView;
    expect(view.status).toBe("PUBLISHED");
    expect(view.moderatedAt).toBeTruthy();
    expect(view.moderatedBy).toBeTruthy();

    const producer = await prisma.producerProfile.findUniqueOrThrow({
      where: { id: producerId },
    });
    expect(producer.canSearchTalent).toBe(true);
    expect(producer.firstProjectApprovedAt).not.toBeNull();
    const ts = producer.firstProjectApprovedAt!.getTime();
    expect(ts).toBeGreaterThanOrEqual(before);
    expect(ts).toBeLessThanOrEqual(after);
  });

  it("5. publishing producer can search talent (gate open)", async () => {
    const { accessToken: prodToken } = await makeProducer(NORM_VERIFIED, {
      verified: true,
    });
    const { accessToken: adminToken } = await makeAdmin();
    await makeTalent();
    const project = await createDraftWithRole(prodToken);
    await request(ctx.app.getHttpServer())
      .post(`/v1/projects/${project.id}/submit`)
      .set("Authorization", `Bearer ${prodToken}`)
      .expect(201);
    await request(ctx.app.getHttpServer())
      .post(`/v1/admin/projects/${project.id}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);

    const search = await request(ctx.app.getHttpServer())
      .get("/v1/talents")
      .set("Authorization", `Bearer ${prodToken}`)
      .expect(200);

    expect(search.body).toHaveProperty("items");
    expect(Array.isArray(search.body.items)).toBe(true);
    expect(search.body.items.length).toBeGreaterThanOrEqual(1);
    expect(search.body).toHaveProperty("nextCursor");

    // Name search: any case, any part of the name.
    const byName = await request(ctx.app.getHttpServer())
      .get("/v1/talents")
      .query({ q: "  test TAL " })
      .set("Authorization", `Bearer ${prodToken}`)
      .expect(200);
    expect(
      byName.body.items.map((r: { displayName: string }) => r.displayName),
    ).toContain("Test Talent");

    const noMatch = await request(ctx.app.getHttpServer())
      .get("/v1/talents")
      .query({ q: "nobody-by-this-name" })
      .set("Authorization", `Bearer ${prodToken}`)
      .expect(200);
    expect(noMatch.body.items).toHaveLength(0);
  });

  it("6. non-publishing producer is blocked from talent search by canSearchTalent gate", async () => {
    const { accessToken: prodToken } = await makeProducer(NORM_OTHER, {
      verified: true,
      canSearchTalent: false,
    });

    const res = await request(ctx.app.getHttpServer())
      .get("/v1/talents")
      .set("Authorization", `Bearer ${prodToken}`)
      .expect(403);
    expect(res.body.code).toBe("PRODUCER_NOT_APPROVED_FOR_SEARCH");
  });

  it("7. admin rejects PENDING_REVIEW → REJECTED + persists rejectionReason", async () => {
    const { accessToken: prodToken } = await makeProducer(NORM_VERIFIED, {
      verified: true,
    });
    const { accessToken: adminToken } = await makeAdmin();
    const project = await createDraftWithRole(prodToken);
    await request(ctx.app.getHttpServer())
      .post(`/v1/projects/${project.id}/submit`)
      .set("Authorization", `Bearer ${prodToken}`)
      .expect(201);

    const reason = "الوصف يحتاج تفاصيل إضافية لكل دور";
    const rejected = await request(ctx.app.getHttpServer())
      .post(`/v1/admin/projects/${project.id}/reject`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason })
      .expect(200);

    const view = rejected.body as ProjectView;
    expect(view.status).toBe("REJECTED");
    expect(view.rejectionReason).toBe(reason);
    expect(view.moderatedAt).toBeTruthy();
  });

  it("8. patching a REJECTED project auto-bumps it to DRAFT and clears moderation metadata", async () => {
    const { accessToken: prodToken } = await makeProducer(NORM_VERIFIED, {
      verified: true,
    });
    const { accessToken: adminToken } = await makeAdmin();
    const project = await createDraftWithRole(prodToken);
    await request(ctx.app.getHttpServer())
      .post(`/v1/projects/${project.id}/submit`)
      .set("Authorization", `Bearer ${prodToken}`)
      .expect(201);
    await request(ctx.app.getHttpServer())
      .post(`/v1/admin/projects/${project.id}/reject`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ reason: "يحتاج تعديل" })
      .expect(200);

    // Producer now patches the body — auto-bump should re-open the DRAFT.
    const patched = await request(ctx.app.getHttpServer())
      .patch(`/v1/projects/${project.id}`)
      .set("Authorization", `Bearer ${prodToken}`)
      .send({ title: "تجربة أداء — معدّلة" })
      .expect(200);

    const view = patched.body as ProjectView;
    expect(view.status).toBe("DRAFT");
    expect(view.rolesFrozen).toBe(false);
    expect(view.moderatedAt).toBeNull();
    expect(view.moderatedBy).toBeNull();
    expect(view.rejectionReason).toBeNull();
    expect(view.title).toBe("تجربة أداء — معدّلة");
  });
});
