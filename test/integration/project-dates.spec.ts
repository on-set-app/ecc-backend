// =============================================================================
// Production round 4 (G) — required project dates, end to end.
// -----------------------------------------------------------------------------
// The apply deadline is a Cairo calendar day: required at submit, refused on a
// day before today (PROJECT_APPLY_DEADLINE_PAST) or after the shoot-start day
// (PROJECT_APPLY_DEADLINE_AFTER_SHOOT), same day allowed both ways. Create
// checks a deadline that is sent; update checks only when the deadline or the
// shoot start moves, so live projects with a past or missing legacy deadline
// keep taking other edits. A deadline of today stays open — listed, appliable
// and untouched by the sweep — until the Cairo day ends. The first approval
// re-checks the deadline (owner decision: never publish a casting call talent
// can't apply to); a re-approval of a project that was already live does not.
// =============================================================================
import request from "supertest";

import { platformDayStartUtc, shiftPlatformDay, toPlatformDay } from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { ProjectService } from "../../src/modules/project/project.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

/** A Cairo calendar day `offset` days from today, in the DateField encoding. */
function dayIso(offset: number): string {
  return `${shiftPlatformDay(toPlatformDay(new Date()), offset)}T00:00:00.000Z`;
}

const SHOOT_START = dayIso(30);

const PROJECT_BODY = {
  title: "Dates Project",
  type: "FILM",
  description: "A long enough description to satisfy the schema.",
  city: "Cairo",
  governorate: "Cairo",
  shootStart: SHOOT_START,
  shootEnd: dayIso(32),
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

describe("integration — round 4 (G) required project dates", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let redis: RedisService;
  let tokens: TokenService;
  /** One admin per test, created on first use. */
  let adminToken: string | null;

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
    adminToken = null;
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

  async function makeProducer() {
    const user = await makeUser("+201011110000", "PRODUCER");
    await prisma.producerProfile.create({
      data: {
        userId: user.id,
        companyName: "Verified Studio",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified: true,
      },
    });
    return user;
  }

  async function makeTalent() {
    const user = await makeUser("+201022220000", "TALENT");
    await prisma.talentProfile.create({
      data: {
        userId: user.id,
        displayName: "Talent 0000",
        dob: new Date("1995-06-15T00:00:00.000Z"),
        gender: "MALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR"],
        languages: ["ARABIC"],
        skills: [],
        dialects: [],
        openToTravel: false,
        weightKg: 70,
      },
    });
    return user;
  }

  async function createProject(
    token: string,
    body: Record<string, unknown>,
  ): Promise<string> {
    const project = await http()
      .post("/v1/projects")
      .set("Authorization", `Bearer ${token}`)
      .send(body)
      .expect(201);
    await http()
      .post(`/v1/projects/${project.body.id}/roles`)
      .set("Authorization", `Bearer ${token}`)
      .send(ROLE_BODY)
      .expect(201);
    return project.body.id as string;
  }

  const submit = (projectId: string, token: string) =>
    http()
      .post(`/v1/projects/${projectId}/submit`)
      .set("Authorization", `Bearer ${token}`);

  const patch = (projectId: string, token: string, body: object) =>
    http()
      .patch(`/v1/projects/${projectId}`)
      .set("Authorization", `Bearer ${token}`)
      .send(body);

  async function moderate(
    projectId: string,
    decision: "approve" | "reject",
    body: object = {},
  ) {
    adminToken ??= (await makeUser("+201099999999", "ADMIN")).token;
    return http()
      .post(`/v1/admin/projects/${projectId}/${decision}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send(body);
  }

  async function approve(projectId: string): Promise<void> {
    expect((await moderate(projectId, "approve")).status).toBe(200);
  }

  /** A published project, then its deadline forced to a legacy value. */
  async function legacyLive(applyDeadline: Date | null) {
    const producer = await makeProducer();
    const projectId = await createProject(producer.token, {
      ...PROJECT_BODY,
      applyDeadline: dayIso(10),
    });
    await submit(projectId, producer.token).expect(201);
    await approve(projectId);
    await prisma.project.update({
      where: { id: projectId },
      data: { applyDeadline },
    });
    return { producer, projectId };
  }

  // ===========================================================================
  // Create
  // ===========================================================================
  describe("create", () => {
    it("opens a draft without a deadline", async () => {
      const producer = await makeProducer();
      const res = await http()
        .post("/v1/projects")
        .set("Authorization", `Bearer ${producer.token}`)
        .send(PROJECT_BODY)
        .expect(201);
      expect(res.body.applyDeadline).toBeNull();
    });

    it.each([
      ["on a past day", { applyDeadline: dayIso(-1) }, "PAST"],
      [
        "after the shoot-start day",
        { applyDeadline: dayIso(31) },
        "AFTER_SHOOT",
      ],
    ])("refuses a deadline %s (409)", async (_label, dates, suffix) => {
      const producer = await makeProducer();
      const res = await http()
        .post("/v1/projects")
        .set("Authorization", `Bearer ${producer.token}`)
        .send({ ...PROJECT_BODY, ...dates })
        .expect(409);
      expect(res.body.code).toBe(`PROJECT_APPLY_DEADLINE_${suffix}`);
      expect(await prisma.project.count()).toBe(0);
    });

    it("accepts a deadline of today and one late on the shoot-start day", async () => {
      const producer = await makeProducer();
      const lateOnShootDay = new Date(
        new Date(SHOOT_START).getTime() + 20 * 3600 * 1000,
      ).toISOString();
      for (const applyDeadline of [dayIso(0), lateOnShootDay]) {
        await http()
          .post("/v1/projects")
          .set("Authorization", `Bearer ${producer.token}`)
          .send({ ...PROJECT_BODY, applyDeadline })
          .expect(201);
      }
    });
  });

  // ===========================================================================
  // Submit
  // ===========================================================================
  describe("submit", () => {
    it("refuses a project without a deadline, then submits once it has one", async () => {
      const producer = await makeProducer();
      const projectId = await createProject(producer.token, PROJECT_BODY);

      const refused = await submit(projectId, producer.token).expect(409);
      expect(refused.body.code).toBe("PROJECT_APPLY_DEADLINE_REQUIRED");

      await patch(projectId, producer.token, {
        applyDeadline: dayIso(10),
      }).expect(200);
      const submitted = await submit(projectId, producer.token).expect(201);
      expect(submitted.body.status).toBe("PENDING_REVIEW");
    });

    it.each([
      ["drifted into the past", dayIso(-2), "PAST"],
      ["after the shoot-start day", dayIso(31), "AFTER_SHOOT"],
    ])(
      "refuses a stored deadline %s (409)",
      async (_label, applyDeadline, suffix) => {
        const producer = await makeProducer();
        const projectId = await createProject(producer.token, PROJECT_BODY);
        // Stored directly: the create/update checks would refuse it.
        await prisma.project.update({
          where: { id: projectId },
          data: { applyDeadline: new Date(applyDeadline) },
        });

        const res = await submit(projectId, producer.token).expect(409);
        expect(res.body.code).toBe(`PROJECT_APPLY_DEADLINE_${suffix}`);
      },
    );

    it("submits a deadline on the shoot-start day", async () => {
      const producer = await makeProducer();
      const projectId = await createProject(producer.token, {
        ...PROJECT_BODY,
        applyDeadline: SHOOT_START,
      });
      await submit(projectId, producer.token).expect(201);
    });

    it("keeps a deadline of today open once live: listed, appliable, not swept", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      // Today's date at 00:00Z — an instant that has usually already passed.
      const projectId = await createProject(producer.token, {
        ...PROJECT_BODY,
        applyDeadline: dayIso(0),
      });
      await submit(projectId, producer.token).expect(201);
      await approve(projectId);
      const role = await prisma.role.findFirstOrThrow({ where: { projectId } });

      const closed = await ctx.app
        .get(ProjectService)
        .closeRolesPastDeadline(new Date(), 500);
      expect(closed).toBe(0);
      const feed = await http()
        .get("/v1/discover/roles")
        .set("Authorization", `Bearer ${talent.token}`)
        .expect(200);
      expect(
        (feed.body.items as Array<{ id: string }>).map((r) => r.id),
      ).toContain(role.id);
      await http()
        .post(`/v1/roles/${role.id}/applications`)
        .set("Authorization", `Bearer ${talent.token}`)
        .send({})
        .expect(201);

      // Yesterday's deadline, by contrast, is swept.
      await prisma.project.update({
        where: { id: projectId },
        data: { applyDeadline: new Date(dayIso(-1)) },
      });
      expect(
        await ctx.app
          .get(ProjectService)
          .closeRolesPastDeadline(new Date(), 500),
      ).toBe(1);
    });
  });

  // ===========================================================================
  // Update — live projects and legacy deadlines
  // ===========================================================================
  describe("update", () => {
    it.each([
      ["past", new Date(dayIso(-20))],
      ["missing", null],
    ])(
      "still edits a live project whose legacy deadline is %s",
      async (_label, applyDeadline) => {
        const { producer, projectId } = await legacyLive(applyDeadline);

        // A logistics edit that re-sends the stored dates untouched.
        await patch(projectId, producer.token, {
          addressLine: "12 Nile St",
          shootStart: SHOOT_START,
          ...(applyDeadline
            ? { applyDeadline: applyDeadline.toISOString() }
            : {}),
        }).expect(200);
        // A text edit, which goes back to review.
        const res = await patch(projectId, producer.token, {
          title: "A renamed casting call",
        }).expect(200);
        expect(res.body.status).toBe("PENDING_REVIEW");
      },
    );

    it("lets a live project re-send its past deadline as Cairo midnight", async () => {
      const stored = new Date(dayIso(-20));
      const { producer, projectId } = await legacyLive(stored);
      const cairoMidnight = platformDayStartUtc(
        toPlatformDay(stored),
      ).toISOString();
      expect(toPlatformDay(new Date(cairoMidnight))).toBe(
        toPlatformDay(stored),
      );

      await patch(projectId, producer.token, {
        applyDeadline: cairoMidnight,
      }).expect(200);
    });

    it.each([
      ["to a past day", { applyDeadline: dayIso(-1) }, "PAST"],
      ["to null", { applyDeadline: null }, "REQUIRED"],
      ["past the shoot start", { applyDeadline: dayIso(31) }, "AFTER_SHOOT"],
      [
        "by moving the shoot start before it",
        { shootStart: dayIso(5) },
        "AFTER_SHOOT",
      ],
    ])(
      "refuses moving a live deadline %s (409)",
      async (_label, body, suffix) => {
        const { producer, projectId } = await legacyLive(new Date(dayIso(10)));

        const res = await patch(projectId, producer.token, body).expect(409);
        expect(res.body.code).toBe(`PROJECT_APPLY_DEADLINE_${suffix}`);
      },
    );

    it("moves a live deadline to today, live and without review", async () => {
      const { producer, projectId } = await legacyLive(new Date(dayIso(10)));

      const res = await patch(projectId, producer.token, {
        applyDeadline: dayIso(0),
      }).expect(200);
      expect(res.body.status).toBe("PUBLISHED");
      expect(res.body.applyDeadline).toBe(dayIso(0));
    });

    it("refuses reopening applications onto a past day", async () => {
      const { producer, projectId } = await legacyLive(new Date(dayIso(-3)));

      const res = await http()
        .post(`/v1/projects/${projectId}/reopen-applications`)
        .set("Authorization", `Bearer ${producer.token}`)
        .send({ applyDeadline: dayIso(-1) })
        .expect(409);
      expect(res.body.code).toBe("PROJECT_APPLY_DEADLINE_PAST");
    });
  });

  // ===========================================================================
  // Approve — the first publish re-checks the deadline; a re-approval doesn't
  // ===========================================================================
  describe("approve", () => {
    it("refuses to publish a deadline that passed in review, then publishes the producer's fix", async () => {
      const producer = await makeProducer();
      const projectId = await createProject(producer.token, {
        ...PROJECT_BODY,
        applyDeadline: dayIso(0),
      });
      await submit(projectId, producer.token).expect(201);
      // The review outlasted the Cairo day: today's deadline is now past.
      await prisma.project.update({
        where: { id: projectId },
        data: { applyDeadline: new Date(dayIso(-1)) },
      });

      const refused = await moderate(projectId, "approve");
      expect(refused.status).toBe(409);
      expect(refused.body.code).toBe("PROJECT_APPLY_DEADLINE_PAST");
      expect(refused.body.detail).toBe(
        "The application deadline has passed — reject with a reason so the producer can pick a new date",
      );
      // Nothing half-applied: still in the queue, never published, producer
      // not unlocked, no audit row.
      const stored = await prisma.project.findUniqueOrThrow({
        where: { id: projectId },
      });
      expect(stored).toMatchObject({
        status: "PENDING_REVIEW",
        firstPublishedAt: null,
        moderatedAt: null,
        approvedSnapshot: null,
      });
      const profile = await prisma.producerProfile.findUniqueOrThrow({
        where: { userId: producer.id },
      });
      expect(profile.canSearchTalent).toBe(false);
      expect(profile.firstProjectApprovedAt).toBeNull();
      expect(await prisma.auditLog.count()).toBe(0);

      // The moderator rejects; the producer picks a new date and resubmits.
      const rejected = await moderate(projectId, "reject", {
        reason: "The application deadline has passed — pick a new date",
      });
      expect(rejected.status).toBe(200);
      const edited = await patch(projectId, producer.token, {
        applyDeadline: dayIso(5),
      }).expect(200);
      expect(edited.body.status).toBe("DRAFT");
      await submit(projectId, producer.token).expect(201);

      const approved = await moderate(projectId, "approve");
      expect(approved.status).toBe(200);
      expect(approved.body.status).toBe("PUBLISHED");
      expect(approved.body.firstPublishedAt).not.toBeNull();
    });

    it("refuses to publish a never-live project that reached review without a deadline", async () => {
      const producer = await makeProducer();
      const projectId = await createProject(producer.token, PROJECT_BODY);
      // Queued before the deadline was required at submit.
      await prisma.project.update({
        where: { id: projectId },
        data: { status: "PENDING_REVIEW", submittedAt: new Date() },
      });

      const res = await moderate(projectId, "approve");
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("PROJECT_APPLY_DEADLINE_REQUIRED");
      expect(res.body.detail).toBe(
        "The casting call has no application deadline — reject with a reason so the producer can set one",
      );
      expect(
        (await prisma.project.findUniqueOrThrow({ where: { id: projectId } }))
          .status,
      ).toBe("PENDING_REVIEW");
    });

    it.each([
      ["past", new Date(dayIso(-20))],
      ["missing", null],
    ])(
      "re-approves a live project whose legacy deadline is %s after an edit",
      async (_label, applyDeadline) => {
        const { producer, projectId } = await legacyLive(applyDeadline);
        const edited = await patch(projectId, producer.token, {
          title: "A renamed casting call",
        }).expect(200);
        expect(edited.body.status).toBe("PENDING_REVIEW");

        const res = await moderate(projectId, "approve");
        expect(res.status).toBe(200);
        expect(res.body.status).toBe("PUBLISHED");
        expect(res.body.title).toBe("A renamed casting call");
      },
    );
  });
});
