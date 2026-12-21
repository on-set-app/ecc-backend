// =============================================================================
// QA 2026-11-02 — projects slice regressions, end to end against Postgres.
// -----------------------------------------------------------------------------
// The P0 here was data loss: a project that had been live was edited, sent
// back to review, rejected and bumped to DRAFT, and `DELETE /roles/:id` then
// cascaded through its applications, threads and bookings. These scenarios
// keep the real foreign keys in the loop, which a mocked unit test cannot.
// =============================================================================
import request from "supertest";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

const PROJECT_BODY = {
  title: "QA Project",
  type: "FILM",
  description: "A long enough description to satisfy the schema.",
  city: "Cairo",
  governorate: "Cairo",
  shootStart: "2027-04-15T00:00:00.000Z",
  shootEnd: "2027-04-30T00:00:00.000Z",
  // Round 4 (G): submit requires an apply deadline.
  applyDeadline: "2027-04-10T00:00:00.000Z",
};

const ROLE_BODY = {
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
};

describe("integration — QA 2026-11-02 projects slice", () => {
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
    await prisma.auditLog.deleteMany();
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

  async function makeUser(
    phone: string,
    role: "PRODUCER" | "ADMIN" | "TALENT",
  ): Promise<{ id: string; token: string }> {
    const user = await prisma.user.create({
      data: { phone, role, roleConfirmedAt: new Date(), locale: "ar" },
    });
    const token = (await tokens.issuePair({ userId: user.id, role }))
      .accessToken;
    return { id: user.id, token };
  }

  async function makeProducer(phone = "+201011110000") {
    const user = await makeUser(phone, "PRODUCER");
    const profile = await prisma.producerProfile.create({
      data: {
        userId: user.id,
        companyName: "Verified Studio",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified: true,
      },
    });
    return { ...user, producerId: profile.id };
  }

  async function makeTalent(phone: string, gender: "MALE" | "FEMALE") {
    const user = await makeUser(phone, "TALENT");
    const talent = await prisma.talentProfile.create({
      data: {
        userId: user.id,
        displayName: `Talent ${phone.slice(-4)}`,
        dob: new Date("1995-06-15T00:00:00.000Z"),
        gender,
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR"],
        languages: ["ARABIC"],
        skills: [],
        dialects: [],
        openToTravel: false,
        allergies: "peanuts",
        bloodType: "A_POS",
        weightKg: 70,
      },
    });
    return { ...user, talentId: talent.id };
  }

  async function draftWithRole(producerToken: string) {
    const project = await http()
      .post("/v1/projects")
      .set("Authorization", `Bearer ${producerToken}`)
      .send(PROJECT_BODY)
      .expect(201);
    const role = await http()
      .post(`/v1/projects/${project.body.id}/roles`)
      .set("Authorization", `Bearer ${producerToken}`)
      .send(ROLE_BODY)
      .expect(201);
    return { projectId: project.body.id as string, roleId: role.body.id };
  }

  async function publish(
    projectId: string,
    producerToken: string,
    adminToken: string,
  ) {
    await http()
      .post(`/v1/projects/${projectId}/submit`)
      .set("Authorization", `Bearer ${producerToken}`)
      .expect(201);
    await http()
      .post(`/v1/admin/projects/${projectId}/approve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);
  }

  async function livePublishedProject() {
    const producer = await makeProducer();
    const admin = await makeUser("+201099999999", "ADMIN");
    const { projectId, roleId } = await draftWithRole(producer.token);
    await publish(projectId, producer.token, admin.token);
    return { producer, admin, projectId, roleId };
  }

  // ===========================================================================
  // P0 — deletion never cascades through live history
  // ===========================================================================
  describe("deletion", () => {
    it("refuses to delete a role or project that was once published, even after it is back in DRAFT", async () => {
      const { producer, admin, projectId, roleId } =
        await livePublishedProject();
      const talent = await makeTalent("+201022220000", "MALE");
      await http()
        .post(`/v1/roles/${roleId}/applications`)
        .set("Authorization", `Bearer ${talent.token}`)
        .send({})
        .expect(201);

      // Live edit → review → reject → re-edit bumps it to DRAFT.
      await http()
        .patch(`/v1/projects/${projectId}`)
        .set("Authorization", `Bearer ${producer.token}`)
        .send({ title: "QA Project — new title" })
        .expect(200);
      await http()
        .post(`/v1/admin/projects/${projectId}/reject`)
        .set("Authorization", `Bearer ${admin.token}`)
        .send({ reason: "Fix the title" })
        .expect(200);
      const bumped = await http()
        .patch(`/v1/projects/${projectId}`)
        .set("Authorization", `Bearer ${producer.token}`)
        .send({ title: "QA Project — fixed" })
        .expect(200);
      expect(bumped.body.status).toBe("DRAFT");

      const roleDelete = await http()
        .delete(`/v1/roles/${roleId}`)
        .set("Authorization", `Bearer ${producer.token}`)
        .expect(409);
      expect(roleDelete.body.code).toBe("ROLE_NOT_DELETABLE");

      const projectDelete = await http()
        .delete(`/v1/projects/${projectId}`)
        .set("Authorization", `Bearer ${producer.token}`)
        .expect(409);
      expect(projectDelete.body.code).toBe("PROJECT_NOT_DELETABLE");

      expect(await prisma.application.count({ where: { roleId } })).toBe(1);
      expect(
        (await prisma.project.findUniqueOrThrow({ where: { id: projectId } }))
          .deletedAt,
      ).toBeNull();
    });

    it("still lets a producer discard a role and a draft that never went live", async () => {
      const producer = await makeProducer();
      const { projectId, roleId } = await draftWithRole(producer.token);
      await http()
        .delete(`/v1/roles/${roleId}`)
        .set("Authorization", `Bearer ${producer.token}`)
        .expect(204);
      await http()
        .delete(`/v1/projects/${projectId}`)
        .set("Authorization", `Bearer ${producer.token}`)
        .expect(204);
    });

    it("stamps firstPublishedAt once, on the first approval", async () => {
      const { projectId } = await livePublishedProject();
      const row = await prisma.project.findUniqueOrThrow({
        where: { id: projectId },
      });
      expect(row.firstPublishedAt).toBeInstanceOf(Date);
    });
  });

  // ===========================================================================
  // Live edits go back to review; coded validation errors
  // ===========================================================================
  describe("live edits", () => {
    it("sends the project back to review when a live role's pay changes", async () => {
      const { producer, projectId, roleId } = await livePublishedProject();
      const before = Date.now();
      await http()
        .patch(`/v1/roles/${roleId}`)
        .set("Authorization", `Bearer ${producer.token}`)
        .send({ payAmountEgp: 60000 })
        .expect(200);
      const row = await prisma.project.findUniqueOrThrow({
        where: { id: projectId },
      });
      expect(row.status).toBe("PENDING_REVIEW");
      expect(row.submittedAt?.getTime()).toBeGreaterThanOrEqual(before);
    });

    it("sends the project back to review when a live role's height range changes (decision 14)", async () => {
      const { producer, projectId, roleId } = await livePublishedProject();
      await http()
        .patch(`/v1/roles/${roleId}`)
        .set("Authorization", `Bearer ${producer.token}`)
        .send({ heightMinCm: 175 })
        .expect(200);
      const row = await prisma.project.findUniqueOrThrow({
        where: { id: projectId },
      });
      expect(row.status).toBe("PENDING_REVIEW");
    });

    it("stores a role's look ranges and refuses one inverted across patches (decision 14)", async () => {
      const producer = await makeProducer();
      const project = await http()
        .post("/v1/projects")
        .set("Authorization", `Bearer ${producer.token}`)
        .send(PROJECT_BODY)
        .expect(201);
      const role = await http()
        .post(`/v1/projects/${project.body.id}/roles`)
        .set("Authorization", `Bearer ${producer.token}`)
        .send({
          ...ROLE_BODY,
          heightMinCm: 170,
          heightMaxCm: 185,
          weightMaxKg: 80,
        })
        .expect(201);
      expect(role.body).toMatchObject({
        heightMinCm: 170,
        heightMaxCm: 185,
        weightMinKg: null,
        weightMaxKg: 80,
      });
      await http()
        .patch(`/v1/roles/${role.body.id}`)
        .set("Authorization", `Bearer ${producer.token}`)
        .send({ weightMinKg: 90 })
        .expect(409);
      await http()
        .post(`/v1/projects/${project.body.id}/roles`)
        .set("Authorization", `Bearer ${producer.token}`)
        .send({ ...ROLE_BODY, heightMinCm: 99 })
        .expect(400);
    });

    it("sends the project back to review when a role is added to it", async () => {
      const { producer, projectId } = await livePublishedProject();
      const before = Date.now();
      await http()
        .post(`/v1/projects/${projectId}/roles`)
        .set("Authorization", `Bearer ${producer.token}`)
        .send({ ...ROLE_BODY, title: "Second role" })
        .expect(201);
      const row = await prisma.project.findUniqueOrThrow({
        where: { id: projectId },
      });
      expect(row.status).toBe("PENDING_REVIEW");
      expect(row.submittedAt?.getTime()).toBeGreaterThanOrEqual(before);
    });

    it("sends the project back to review when its city changes", async () => {
      const { producer, projectId } = await livePublishedProject();
      const before = Date.now();
      const res = await http()
        .patch(`/v1/projects/${projectId}`)
        .set("Authorization", `Bearer ${producer.token}`)
        .send({ city: "Maadi" })
        .expect(200);
      expect(res.body.status).toBe("PENDING_REVIEW");
      const row = await prisma.project.findUniqueOrThrow({
        where: { id: projectId },
      });
      expect(row.submittedAt?.getTime()).toBeGreaterThanOrEqual(before);
    });

    it("answers a free-text city and a past shoot date with their own codes", async () => {
      const producer = await makeProducer();
      const city = await http()
        .post("/v1/projects")
        .set("Authorization", `Bearer ${producer.token}`)
        .send({ ...PROJECT_BODY, city: "call 01012345678" })
        .expect(400);
      expect(city.body.code).toBe("PROJECT_CITY_INVALID");
      const past = await http()
        .post("/v1/projects")
        .set("Authorization", `Bearer ${producer.token}`)
        .send({
          ...PROJECT_BODY,
          shootStart: "2020-01-01T00:00:00.000Z",
          shootEnd: "2020-01-02T00:00:00.000Z",
        })
        .expect(400);
      expect(past.body.code).toBe("PROJECT_DATE_IN_PAST");
    });
  });

  // ===========================================================================
  // Production round 2 (decision 6) — location optional until submit
  // ===========================================================================
  describe("location optional until submit", () => {
    it("opens a draft with no location, refuses its submit, then submits once it has one", async () => {
      const producer = await makeProducer();
      const auth = `Bearer ${producer.token}`;
      const { city: _c, governorate: _g, ...noLocation } = PROJECT_BODY;

      const created = await http()
        .post("/v1/projects")
        .set("Authorization", auth)
        .send(noLocation)
        .expect(201);
      expect(created.body.city).toBeNull();
      expect(created.body.governorate).toBeNull();
      const projectId = created.body.id as string;
      await http()
        .post(`/v1/projects/${projectId}/roles`)
        .set("Authorization", auth)
        .send(ROLE_BODY)
        .expect(201);

      const refused = await http()
        .post(`/v1/projects/${projectId}/submit`)
        .set("Authorization", auth)
        .expect(409);
      expect(refused.body.code).toBe("PROJECT_LOCATION_REQUIRED");

      // A governorate alone is still not enough.
      await http()
        .patch(`/v1/projects/${projectId}`)
        .set("Authorization", auth)
        .send({ governorate: "Giza" })
        .expect(200);
      const stillRefused = await http()
        .post(`/v1/projects/${projectId}/submit`)
        .set("Authorization", auth)
        .expect(409);
      expect(stillRefused.body.code).toBe("PROJECT_LOCATION_REQUIRED");

      await http()
        .patch(`/v1/projects/${projectId}`)
        .set("Authorization", auth)
        .send({ city: "Sheikh Zayed" })
        .expect(200);
      const submitted = await http()
        .post(`/v1/projects/${projectId}/submit`)
        .set("Authorization", auth)
        .expect(201);
      expect(submitted.body.status).toBe("PENDING_REVIEW");
      expect(submitted.body.city).toBe("Sheikh Zayed");
      expect(submitted.body.governorate).toBe("Giza");
    });

    it("refuses to clear a location with null", async () => {
      const producer = await makeProducer();
      const { projectId } = await draftWithRole(producer.token);
      await http()
        .patch(`/v1/projects/${projectId}`)
        .set("Authorization", `Bearer ${producer.token}`)
        .send({ city: null })
        .expect(400);
    });

    it("lets the database hold a location-less project only while it is a draft", async () => {
      // The submit check is the app's rule; this is the database's backstop
      // for any write path that skips it (an admin tool, a seed, a restore),
      // so talent-facing reads can trust a non-draft project's location.
      const producer = await makeProducer();
      const { city: _c, governorate: _g, ...noLocation } = PROJECT_BODY;
      const created = await http()
        .post("/v1/projects")
        .set("Authorization", `Bearer ${producer.token}`)
        .send(noLocation)
        .expect(201);
      const projectId = created.body.id as string;

      await expect(
        prisma.project.update({
          where: { id: projectId },
          data: { status: "PUBLISHED" },
        }),
      ).rejects.toThrow(/project_location_after_draft/);

      const { projectId: locatedId } = await draftWithRole(producer.token);
      await prisma.project.update({
        where: { id: locatedId },
        data: { status: "PUBLISHED" },
      });
      await expect(
        prisma.project.update({
          where: { id: locatedId },
          data: { city: null },
        }),
      ).rejects.toThrow(/project_location_after_draft/);
    });
  });

  // ===========================================================================
  // Public talent profile + invalid path ids
  // ===========================================================================
  describe("public talent profile", () => {
    it("returns only the public subset to an anonymous caller", async () => {
      const talent = await makeTalent("+201033330000", "FEMALE");
      await prisma.talentProfile.update({
        where: { id: talent.talentId },
        data: {
          socialLinks: [
            { platform: "INSTAGRAM", url: "https://instagram.com/x" },
          ],
          maritalStatus: "SINGLE",
          fears: ["مرتفعات"],
        },
      });
      for (const path of [
        `/v1/public/talents/${talent.talentId}`,
        `/v1/talents/${talent.talentId}`,
      ]) {
        const res = await http().get(path).expect(200);
        expect(res.body).toMatchObject({
          weightKg: null,
          fears: [],
          socialLinks: [],
        });
        // Profile phase B2: absent, not null.
        expect(res.body).not.toHaveProperty("allergies");
        expect(res.body).not.toHaveProperty("bloodType");
        expect(res.body).not.toHaveProperty("maritalStatus");
      }
    });

    it.each([
      "/v1/public/talents/%00",
      "/v1/talents/%00",
      "/v1/public/producers/%00",
      "/v1/public/talents/by-slug/a%00b",
    ])("answers %s with 400, not 500", async (path) => {
      const res = await http().get(path);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("VALIDATION_FAILED");
    });
  });

  // ===========================================================================
  // Discovery: suspended/deleted producers and lapsed deadlines
  // ===========================================================================
  describe("discovery", () => {
    async function feedIds(token: string): Promise<string[]> {
      const res = await http()
        .get("/v1/discover/roles")
        .set("Authorization", `Bearer ${token}`)
        .expect(200);
      return (res.body.items as Array<{ id: string }>).map((r) => r.id);
    }

    it.each([
      ["suspended", { suspendedAt: new Date() }],
      ["deleted", { deletedAt: new Date() }],
    ])(
      "drops a %s producer's calls from the feed and the role detail",
      async (_label, userPatch) => {
        const { producer, roleId } = await livePublishedProject();
        const talent = await makeTalent("+201044440000", "MALE");
        expect(await feedIds(talent.token)).toContain(roleId);

        await prisma.user.update({
          where: { id: producer.id },
          data: userPatch,
        });
        expect(await feedIds(talent.token)).not.toContain(roleId);
        await http()
          .get(`/v1/discover/roles/${roleId}`)
          .set("Authorization", `Bearer ${talent.token}`)
          .expect(404);
      },
    );

    it("drops a role once its apply-deadline day is over, before the sweep", async () => {
      const { projectId, roleId } = await livePublishedProject();
      const talent = await makeTalent("+201055550000", "MALE");
      // Round 4 (G): the deadline is a Cairo day; yesterday's has passed.
      await prisma.project.update({
        where: { id: projectId },
        data: { applyDeadline: new Date(Date.now() - 2 * 86_400_000) },
      });
      expect(await feedIds(talent.token)).not.toContain(roleId);
    });
  });

  // ===========================================================================
  // ROLE_MATCHED: gender-aware, once per talent per role
  // ===========================================================================
  describe("role-match alerts", () => {
    async function alertsFor(userId: string): Promise<number> {
      return prisma.notification.count({
        where: { userId, type: "ROLE_MATCHED" },
      });
    }
    async function settle(): Promise<void> {
      // The fan-out runs on the event bus after the approval returns.
      await new Promise((resolve) => setTimeout(resolve, 300));
    }

    it("alerts the matching gender once, and not again after a re-approval", async () => {
      const male = await makeTalent("+201066660000", "MALE");
      const female = await makeTalent("+201077770000", "FEMALE");
      const { producer, admin, projectId } = await livePublishedProject();
      await settle();
      expect(await alertsFor(male.id)).toBe(1);
      expect(await alertsFor(female.id)).toBe(0);

      await http()
        .patch(`/v1/projects/${projectId}`)
        .set("Authorization", `Bearer ${producer.token}`)
        .send({ title: "QA Project — retitled" })
        .expect(200);
      await http()
        .post(`/v1/admin/projects/${projectId}/approve`)
        .set("Authorization", `Bearer ${admin.token}`)
        .expect(200);
      await settle();
      expect(await alertsFor(male.id)).toBe(1);
    });
  });
});
