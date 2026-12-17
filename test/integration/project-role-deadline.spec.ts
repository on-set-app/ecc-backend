// =============================================================================
// Owner rule 2026-12-17 — a producer adds roles only until the project's
// deadline, end to end.
// -----------------------------------------------------------------------------
// The deadline is applyDeadline, a Cairo calendar day (the shared rule in
// shared/scheduling/apply-deadline.ts): roles can be added through the whole
// day, and from the next Cairo day POST /v1/projects/:id/roles answers 409
// PROJECT_ROLE_DEADLINE_PASSED (params.applyDeadline). Drafts and live
// projects alike; no deadline means no limit; a project that takes no roles
// in its status still answers PROJECT_NOT_EDITABLE. ProjectView.canAddRoles
// says the same up front. Moving the deadline — PATCH, or reopen-applications
// on a live project — allows adding again.
// =============================================================================
import request from "supertest";

import { shiftPlatformDay, toPlatformDay } from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { ProjectService } from "../../src/modules/project/project.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

/** A Cairo calendar day `offset` days from today, in the DateField encoding. */
function dayIso(offset: number): string {
  return `${shiftPlatformDay(toPlatformDay(new Date()), offset)}T00:00:00.000Z`;
}

const PROJECT_BODY = {
  title: "Role Deadline Project",
  type: "FILM",
  description: "A long enough description to satisfy the schema.",
  city: "Cairo",
  governorate: "Cairo",
  shootStart: dayIso(30),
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

describe("integration — adding roles stops at the project's deadline", () => {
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
    await prisma.refreshToken.deleteMany();
    await prisma.user.deleteMany();
  });

  const http = () => request(ctx.app.getHttpServer());

  async function makeUser(
    phone: string,
    role: "PRODUCER" | "ADMIN",
  ): Promise<{ id: string; token: string }> {
    const user = await prisma.user.create({
      data: { phone, role, roleConfirmedAt: new Date(), locale: "ar" },
    });
    const token = (await tokens.issuePair({ userId: user.id, role }))
      .accessToken;
    return { id: user.id, token };
  }

  async function makeProducer(): Promise<string> {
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
    return user.token;
  }

  async function createDraft(
    token: string,
    body: Record<string, unknown> = {},
  ): Promise<string> {
    const res = await http()
      .post("/v1/projects")
      .set("Authorization", `Bearer ${token}`)
      .send({ ...PROJECT_BODY, ...body })
      .expect(201);
    return res.body.id as string;
  }

  const addRole = (projectId: string, token: string) =>
    http()
      .post(`/v1/projects/${projectId}/roles`)
      .set("Authorization", `Bearer ${token}`)
      .send(ROLE_BODY);

  const getProject = (projectId: string, token: string) =>
    http()
      .get(`/v1/projects/${projectId}`)
      .set("Authorization", `Bearer ${token}`)
      .expect(200);

  /** Stored directly: every write path refuses a deadline in the past. */
  const setDeadline = (projectId: string, applyDeadline: string | null) =>
    prisma.project.update({
      where: { id: projectId },
      data: {
        applyDeadline: applyDeadline === null ? null : new Date(applyDeadline),
      },
    });

  /** A live project with one role and a deadline ten days out. */
  async function liveProject(token: string): Promise<string> {
    const projectId = await createDraft(token, { applyDeadline: dayIso(10) });
    await addRole(projectId, token).expect(201);
    await http()
      .post(`/v1/projects/${projectId}/submit`)
      .set("Authorization", `Bearer ${token}`)
      .expect(201);
    const admin = await makeUser("+201099999999", "ADMIN");
    const approved = await http()
      .post(`/v1/admin/projects/${projectId}/approve`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({});
    expect(approved.status).toBe(200);
    expect(approved.body.status).toBe("PUBLISHED");
    return projectId;
  }

  it("a draft takes roles through its deadline day, then refuses until the deadline moves", async () => {
    const token = await makeProducer();
    // Today's deadline at 00:00Z — an instant that has usually passed, but
    // the Cairo day has not.
    const projectId = await createDraft(token, { applyDeadline: dayIso(0) });
    expect((await getProject(projectId, token)).body.canAddRoles).toBe(true);
    await addRole(projectId, token).expect(201);

    // The Cairo day is over.
    await setDeadline(projectId, dayIso(-1));
    const view = await getProject(projectId, token);
    expect(view.body.canAddRoles).toBe(false);
    const list = await http()
      .get("/v1/projects/me")
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    expect(list.body).toEqual([
      expect.objectContaining({ id: projectId, canAddRoles: false }),
    ]);

    const refused = await addRole(projectId, token).expect(409);
    expect(refused.body.code).toBe("PROJECT_ROLE_DEADLINE_PASSED");
    expect(refused.body.params).toEqual({ applyDeadline: dayIso(-1) });
    expect(refused.body.detail).toBe(
      "The deadline for this project has passed. Move the deadline to add roles.",
    );
    expect(await prisma.role.count({ where: { projectId } })).toBe(1);

    // The producer moves the deadline; adding works again.
    const moved = await http()
      .patch(`/v1/projects/${projectId}`)
      .set("Authorization", `Bearer ${token}`)
      .send({ applyDeadline: dayIso(5) })
      .expect(200);
    expect(moved.body.canAddRoles).toBe(true);
    await addRole(projectId, token).expect(201);
    expect(await prisma.role.count({ where: { projectId } })).toBe(2);
  });

  it("a live project past its deadline refuses without going back to review; reopen-applications allows it again", async () => {
    const token = await makeProducer();
    const projectId = await liveProject(token);
    expect((await getProject(projectId, token)).body.canAddRoles).toBe(true);

    // Two days past, and the hourly sweep has closed the role.
    await setDeadline(projectId, dayIso(-2));
    expect(
      await ctx.app.get(ProjectService).closeRolesPastDeadline(new Date(), 500),
    ).toBe(1);
    expect((await getProject(projectId, token)).body.canAddRoles).toBe(false);

    const refused = await addRole(projectId, token).expect(409);
    expect(refused.body.code).toBe("PROJECT_ROLE_DEADLINE_PASSED");
    expect(refused.body.params).toEqual({ applyDeadline: dayIso(-2) });
    const stored = await prisma.project.findUniqueOrThrow({
      where: { id: projectId },
    });
    expect(stored.status).toBe("PUBLISHED");
    expect(await prisma.role.count({ where: { projectId } })).toBe(1);

    // A new deadline brings the call back, and with it adding roles.
    const reopened = await http()
      .post(`/v1/projects/${projectId}/reopen-applications`)
      .set("Authorization", `Bearer ${token}`)
      .send({ applyDeadline: dayIso(7) })
      .expect(200);
    expect(reopened.body.canAddRoles).toBe(true);
    await addRole(projectId, token).expect(201);
    // As before this rule: a new role on a live call goes back to review.
    expect((await getProject(projectId, token)).body.status).toBe(
      "PENDING_REVIEW",
    );
  });

  it("a live project with no deadline (published before it was required) has no limit", async () => {
    const token = await makeProducer();
    const projectId = await liveProject(token);
    await setDeadline(projectId, null);

    expect((await getProject(projectId, token)).body.canAddRoles).toBe(true);
    await addRole(projectId, token).expect(201);
  });

  it("a closed project past its deadline still answers PROJECT_NOT_EDITABLE", async () => {
    const token = await makeProducer();
    const projectId = await createDraft(token, { applyDeadline: dayIso(3) });
    await prisma.project.update({
      where: { id: projectId },
      data: {
        status: "CLOSED",
        closedAt: new Date(),
        applyDeadline: new Date(dayIso(-3)),
      },
    });

    expect((await getProject(projectId, token)).body.canAddRoles).toBe(false);
    const refused = await addRole(projectId, token).expect(409);
    expect(refused.body.code).toBe("PROJECT_NOT_EDITABLE");
  });
});
