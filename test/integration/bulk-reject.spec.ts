// =============================================================================
// ON-SET 2 (R-17) — bulk "Not this time": POST /v1/applications/reject.
// -----------------------------------------------------------------------------
//   1. Rejects the producer's live applications, skips final ones, and tells
//      each rejected talent exactly once (same notification as one reject).
//   2. One foreign id fails the whole request with 404 and changes nothing.
//   3. Talent cannot call it; the body is validated (empty / over the cap).
// =============================================================================
import request from "supertest";
import { MAX_BULK_REJECT, type BulkRejectApplicationsResult } from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

describe("integration — bulk Not this time (POST /v1/applications/reject)", () => {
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
    await prisma.notification.deleteMany();
    await prisma.application.deleteMany();
    await prisma.role.deleteMany();
    await prisma.project.deleteMany();
    await prisma.producerProfile.deleteMany();
    await prisma.talentProfile.deleteMany();
    await prisma.refreshToken.deleteMany();
    await prisma.user.deleteMany();
  });

  const http = () => request(ctx.app.getHttpServer());

  async function admin(): Promise<string> {
    const user = await prisma.user.create({
      data: {
        phone: "+201099999999",
        role: "ADMIN",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    return (await tokens.issuePair({ userId: user.id, role: "ADMIN" }))
      .accessToken;
  }

  async function producerWithRole(
    phone: string,
    adminToken: string,
  ): Promise<{ token: string; roleId: string }> {
    const user = await prisma.user.create({
      data: {
        phone,
        role: "PRODUCER",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    await prisma.producerProfile.create({
      data: {
        userId: user.id,
        companyName: `Studio ${phone.slice(-4)}`,
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified: true,
      },
    });
    const token = (
      await tokens.issuePair({ userId: user.id, role: "PRODUCER" })
    ).accessToken;
    const project = await http()
      .post("/v1/projects")
      .set("Authorization", `Bearer ${token}`)
      .send({
        title: "Bulk Project",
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
    const role = await http()
      .post(`/v1/projects/${project.body.id}/roles`)
      .set("Authorization", `Bearer ${token}`)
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
    await http()
      .post(`/v1/projects/${project.body.id}/submit`)
      .set("Authorization", `Bearer ${token}`)
      .expect(201);
    await http()
      .post(`/v1/admin/projects/${project.body.id}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);
    return { token, roleId: role.body.id as string };
  }

  async function apply(
    phone: string,
    roleId: string,
  ): Promise<{ token: string; userId: string; applicationId: string }> {
    const user = await prisma.user.create({
      data: {
        phone,
        role: "TALENT",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    await prisma.talentProfile.create({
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
    const token = (await tokens.issuePair({ userId: user.id, role: "TALENT" }))
      .accessToken;
    const res = await http()
      .post(`/v1/roles/${roleId}/applications`)
      .set("Authorization", `Bearer ${token}`)
      .send({ selectedMediaIds: [] })
      .expect(201);
    return { token, userId: user.id, applicationId: res.body.id as string };
  }

  async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  it("rejects live applications, skips final ones and notifies each talent once", async () => {
    const adminToken = await admin();
    const producer = await producerWithRole("+201011110000", adminToken);
    const a = await apply("+201022220001", producer.roleId);
    const b = await apply("+201022220002", producer.roleId);
    const c = await apply("+201022220003", producer.roleId);
    await http()
      .post(`/v1/applications/${b.applicationId}/shortlist`)
      .set("Authorization", `Bearer ${producer.token}`)
      .expect(200);
    await http()
      .post(`/v1/applications/${c.applicationId}/withdraw`)
      .set("Authorization", `Bearer ${c.token}`)
      .expect(200);

    const res = await http()
      .post("/v1/applications/reject")
      .set("Authorization", `Bearer ${producer.token}`)
      .send({
        applicationIds: [
          a.applicationId,
          b.applicationId,
          c.applicationId,
          a.applicationId,
        ],
      })
      .expect(200);
    await settle();

    const body = res.body as BulkRejectApplicationsResult;
    expect(body.results).toEqual([
      {
        applicationId: a.applicationId,
        outcome: "REJECTED",
        status: "REJECTED",
      },
      {
        applicationId: b.applicationId,
        outcome: "REJECTED",
        status: "REJECTED",
      },
      {
        applicationId: c.applicationId,
        outcome: "SKIPPED",
        status: "WITHDRAWN",
      },
    ]);
    for (const talent of [a, b]) {
      expect(
        await prisma.notification.count({
          where: { userId: talent.userId, type: "APPLICATION_REJECTED" },
        }),
      ).toBe(1);
    }
    expect(
      await prisma.notification.count({
        where: { userId: c.userId, type: "APPLICATION_REJECTED" },
      }),
    ).toBe(0);
  });

  it("fails with 404 and changes nothing when one id is another producer's", async () => {
    const adminToken = await admin();
    const mine = await producerWithRole("+201011110000", adminToken);
    const theirs = await producerWithRole("+201011110001", adminToken);
    const own = await apply("+201022220001", mine.roleId);
    const foreign = await apply("+201022220002", theirs.roleId);

    await http()
      .post("/v1/applications/reject")
      .set("Authorization", `Bearer ${mine.token}`)
      .send({ applicationIds: [own.applicationId, foreign.applicationId] })
      .expect(404);

    const rows = await prisma.application.findMany({
      where: { id: { in: [own.applicationId, foreign.applicationId] } },
      select: { status: true },
    });
    expect(rows.map((r) => r.status)).toEqual(["SUBMITTED", "SUBMITTED"]);
  });

  it("is producer-only and validates the body", async () => {
    const adminToken = await admin();
    const producer = await producerWithRole("+201011110000", adminToken);
    const talent = await apply("+201022220001", producer.roleId);

    await http()
      .post("/v1/applications/reject")
      .set("Authorization", `Bearer ${talent.token}`)
      .send({ applicationIds: [talent.applicationId] })
      .expect(403);
    await http()
      .post("/v1/applications/reject")
      .set("Authorization", `Bearer ${producer.token}`)
      .send({ applicationIds: [] })
      .expect(400);
    await http()
      .post("/v1/applications/reject")
      .set("Authorization", `Bearer ${producer.token}`)
      .send({
        applicationIds: Array.from(
          { length: MAX_BULK_REJECT + 1 },
          (_, i) => `a${i}`,
        ),
      })
      .expect(400);
  });
});
