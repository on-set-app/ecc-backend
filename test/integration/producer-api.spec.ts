// =============================================================================
// ON-SET producer screens — the small endpoints the mobile app needs:
// close/reopen one role, the invitations a producer sent one talent, and the
// talent profile a producer opens (gender, and the unverified-producer code).
// =============================================================================
import request from "supertest";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

const PROJECT_BODY = {
  title: "Producer API Project",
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

describe("integration — producer API (close role, sent invitations, profile)", () => {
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
    await prisma.invitation.deleteMany();
    await prisma.application.deleteMany();
    await prisma.role.deleteMany();
    await prisma.project.deleteMany();
    await prisma.producerProfile.deleteMany();
    await prisma.talentProfile.deleteMany();
    await prisma.refreshToken.deleteMany();
    await prisma.user.deleteMany();
  });

  const http = () => request(ctx.app.getHttpServer());
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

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

  async function makeProducer(phone = "+201011110000", verified = true) {
    const user = await makeUser(phone, "PRODUCER");
    const profile = await prisma.producerProfile.create({
      data: {
        userId: user.id,
        companyName: "Studio",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified,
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
      },
    });
    return { ...user, talentId: talent.id };
  }

  async function liveProject() {
    const producer = await makeProducer();
    const admin = await makeUser("+201099999999", "ADMIN");
    const project = await http()
      .post("/v1/projects")
      .set(auth(producer.token))
      .send(PROJECT_BODY)
      .expect(201);
    const projectId = project.body.id as string;
    const role = await http()
      .post(`/v1/projects/${projectId}/roles`)
      .set(auth(producer.token))
      .send(ROLE_BODY)
      .expect(201);
    await http()
      .post(`/v1/projects/${projectId}/submit`)
      .set(auth(producer.token))
      .expect(201);
    await http()
      .post(`/v1/admin/projects/${projectId}/approve`)
      .set(auth(admin.token))
      .expect(200);
    return { producer, admin, projectId, roleId: role.body.id as string };
  }

  // ===========================================================================
  // POST /v1/roles/:id/close and /reopen
  // ===========================================================================
  describe("close / reopen a role", () => {
    it("closes idempotently, keeps the project live and the applicant SUBMITTED", async () => {
      const { producer, projectId, roleId } = await liveProject();
      const talent = await makeTalent("+201022220000", "MALE");
      await http()
        .post(`/v1/roles/${roleId}/applications`)
        .set(auth(talent.token))
        .send({})
        .expect(201);

      const first = await http()
        .post(`/v1/roles/${roleId}/close`)
        .set(auth(producer.token))
        .expect(200);
      expect(first.body.id).toBe(roleId);
      expect(first.body.closedAt).toEqual(expect.any(String));
      expect(first.body.autoClosedAt).toBeNull();

      const second = await http()
        .post(`/v1/roles/${roleId}/close`)
        .set(auth(producer.token))
        .expect(200);
      expect(second.body.closedAt).toBe(first.body.closedAt);

      const project = await prisma.project.findUniqueOrThrow({
        where: { id: projectId },
      });
      expect(project.status).toBe("PUBLISHED");
      const app = await prisma.application.findFirstOrThrow({
        where: { roleId },
      });
      expect(app.status).toBe("SUBMITTED");

      // A closed role takes no new applications.
      const other = await makeTalent("+201022220001", "MALE");
      const refused = await http()
        .post(`/v1/roles/${roleId}/applications`)
        .set(auth(other.token))
        .send({})
        .expect(409);
      expect(refused.body.code).toBe("ROLE_NOT_OPEN");
    });

    it("returns the same RoleView shape as PATCH /roles/:id", async () => {
      const { producer, roleId } = await liveProject();
      const patched = await http()
        .patch(`/v1/roles/${roleId}`)
        .set(auth(producer.token))
        .send({ headcount: 2 })
        .expect(200);
      const closed = await http()
        .post(`/v1/roles/${roleId}/close`)
        .set(auth(producer.token))
        .expect(200);
      expect(Object.keys(closed.body).sort()).toEqual(
        Object.keys(patched.body).sort(),
      );
    });

    it("reopens a closed role so talent can apply again", async () => {
      const { producer, roleId } = await liveProject();
      await http()
        .post(`/v1/roles/${roleId}/close`)
        .set(auth(producer.token))
        .expect(200);
      const reopened = await http()
        .post(`/v1/roles/${roleId}/reopen`)
        .set(auth(producer.token))
        .expect(200);
      expect(reopened.body.closedAt).toBeNull();

      const talent = await makeTalent("+201022220002", "MALE");
      await http()
        .post(`/v1/roles/${roleId}/applications`)
        .set(auth(talent.token))
        .send({})
        .expect(201);
    });

    it("refuses to reopen a role once the project is closed", async () => {
      const { producer, projectId, roleId } = await liveProject();
      await http()
        .post(`/v1/projects/${projectId}/close`)
        .set(auth(producer.token))
        .expect(200);
      const res = await http()
        .post(`/v1/roles/${roleId}/reopen`)
        .set(auth(producer.token))
        .expect(409);
      expect(res.body.code).toBe("ROLE_NOT_REOPENABLE");
    });

    it("404s another producer's role", async () => {
      const { roleId } = await liveProject();
      const stranger = await makeProducer("+201033330000");
      await http()
        .post(`/v1/roles/${roleId}/close`)
        .set(auth(stranger.token))
        .expect(404);
    });

    it("refuses a role on a draft (delete it instead)", async () => {
      const producer = await makeProducer();
      const project = await http()
        .post("/v1/projects")
        .set(auth(producer.token))
        .send(PROJECT_BODY)
        .expect(201);
      const role = await http()
        .post(`/v1/projects/${project.body.id}/roles`)
        .set(auth(producer.token))
        .send(ROLE_BODY)
        .expect(201);
      const res = await http()
        .post(`/v1/roles/${role.body.id}/close`)
        .set(auth(producer.token))
        .expect(409);
      expect(res.body.code).toBe("ROLE_NOT_CLOSABLE");
    });
  });

  // ===========================================================================
  // GET /v1/invitations/sent
  // ===========================================================================
  describe("sent invitations", () => {
    it("lists what the caller sent one talent, and nothing from other producers", async () => {
      const { producer, roleId } = await liveProject();
      const talent = await makeTalent("+201044440000", "FEMALE");
      const created = await http()
        .post("/v1/invitations")
        .set(auth(producer.token))
        .send({ roleId, talentId: talent.talentId })
        .expect(201);

      const res = await http()
        .get(`/v1/invitations/sent?talentId=${talent.talentId}`)
        .set(auth(producer.token))
        .expect(200);
      expect(res.body).toEqual({
        items: [
          {
            id: created.body.id,
            roleId,
            talentId: talent.talentId,
            status: "PENDING",
            createdAt: created.body.createdAt,
          },
        ],
      });

      const stranger = await makeProducer("+201033330001");
      const empty = await http()
        .get(`/v1/invitations/sent?talentId=${talent.talentId}`)
        .set(auth(stranger.token))
        .expect(200);
      expect(empty.body).toEqual({ items: [] });
    });

    it("requires talentId and a producer caller", async () => {
      const producer = await makeProducer();
      await http()
        .get("/v1/invitations/sent")
        .set(auth(producer.token))
        .expect(400);
      const talent = await makeTalent("+201044440001", "MALE");
      await http()
        .get(`/v1/invitations/sent?talentId=${talent.talentId}`)
        .set(auth(talent.token))
        .expect(403);
    });
  });

  // ===========================================================================
  // GET /v1/talents/:id — what a producer sees
  // ===========================================================================
  describe("talent profile for producers", () => {
    it("includes gender", async () => {
      const { producer } = await liveProject();
      const talent = await makeTalent("+201055550000", "FEMALE");
      const res = await http()
        .get(`/v1/talents/${talent.talentId}`)
        .set(auth(producer.token))
        .expect(200);
      expect(res.body.gender).toBe("FEMALE");
    });

    it("gives an unverified producer 403 PRODUCER_NOT_VERIFIED", async () => {
      const producer = await makeProducer("+201066660000", false);
      const talent = await makeTalent("+201055550001", "MALE");
      const res = await http()
        .get(`/v1/talents/${talent.talentId}`)
        .set(auth(producer.token))
        .expect(403);
      expect(res.body.code).toBe("PRODUCER_NOT_VERIFIED");
    });

    it("keeps PRODUCER_NOT_APPROVED_FOR_SEARCH for a verified producer with nothing published", async () => {
      const producer = await makeProducer("+201066660001", true);
      const talent = await makeTalent("+201055550002", "MALE");
      const res = await http()
        .get(`/v1/talents/${talent.talentId}`)
        .set(auth(producer.token))
        .expect(403);
      expect(res.body.code).toBe("PRODUCER_NOT_APPROVED_FOR_SEARCH");
    });
  });
});
