// =============================================================================
// Round 4 simplification — invite to apply
// (docs/round-4/simplification/01-invite-status.md).
// -----------------------------------------------------------------------------
// GET /v1/invitations/roles?talentId= lists the calling producer's open roles
// (a talent could apply right now) with the talent's relation to each:
// APPLIED (applicationId), INVITED (invitedAt) or NONE. It is gated exactly
// like GET /v1/talents/:id. POST /v1/invitations refusals are 403
// INVITATION_NOT_ALLOWED with params.reason ROLE_NOT_OPEN | ALREADY_APPLIED |
// ALREADY_INVITED.
// =============================================================================
import request from "supertest";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

const DAY_MS = 86_400_000;

interface RoleSpec {
  readonly title: string;
  readonly closedAt?: Date;
  readonly createdAt?: Date;
}

interface ProjectSpec {
  readonly title?: string;
  readonly status?: "DRAFT" | "PUBLISHED";
  readonly createdAt?: Date;
  readonly applyDeadline?: Date;
  readonly roles: readonly RoleSpec[];
}

describe("integration — invite to apply: role status and refusal reasons", () => {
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
  const nextPhone = () => `+2010966${String(++phoneSeq).padStart(5, "0")}`;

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

  async function makeProducer(
    opts: { canSearchTalent?: boolean; verified?: boolean } = {},
  ) {
    const user = await makeUser("PRODUCER");
    const producer = await prisma.producerProfile.create({
      data: {
        userId: user.userId,
        companyName: "Nile Studio",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified: opts.verified ?? true,
        canSearchTalent: opts.canSearchTalent ?? true,
      },
    });
    return { ...user, producerId: producer.id };
  }

  async function makeTalent(
    visibility: "PUBLIC" | "APPLICATIONS_ONLY" | "HIDDEN" = "PUBLIC",
    blockedProducers: string[] = [],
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
        blockedProducers,
      },
    });
    return { ...user, talentId: talent.id };
  }

  /** A project with its roles; returns the role ids in spec order. */
  async function makeProject(
    producerId: string,
    spec: ProjectSpec,
  ): Promise<{ projectId: string; roleIds: string[] }> {
    const project = await prisma.project.create({
      data: {
        producerId,
        title: spec.title ?? "Cairo Nights",
        type: "FILM",
        description: "A feature film shooting in Cairo next spring.",
        city: "Cairo",
        governorate: "Cairo",
        status: spec.status ?? "PUBLISHED",
        rolesFrozen: true,
        applyDeadline: spec.applyDeadline ?? new Date(Date.now() + 14 * DAY_MS),
        shootStart: new Date(Date.now() + 20 * DAY_MS),
        shootEnd: new Date(Date.now() + 30 * DAY_MS),
        ...(spec.createdAt ? { createdAt: spec.createdAt } : {}),
      },
    });
    const roleIds: string[] = [];
    for (const [index, role] of spec.roles.entries()) {
      const created = await prisma.role.create({
        data: {
          projectId: project.id,
          title: role.title,
          category: "ACTOR",
          categories: ["ACTOR"],
          headcount: 1,
          gender: "FEMALE",
          payStatus: "PAID",
          payAmountEgp: 5000,
          description: "A role.",
          closedAt: role.closedAt ?? null,
          // Distinct, increasing creation times unless the spec says.
          createdAt:
            role.createdAt ?? new Date(Date.now() - DAY_MS + index * 1000),
        },
      });
      roleIds.push(created.id);
    }
    return { projectId: project.id, roleIds };
  }

  const inviteRoles = (talentId: string, token: string) =>
    http()
      .get(`/v1/invitations/roles?talentId=${encodeURIComponent(talentId)}`)
      .set(auth(token));

  const invite = (roleId: string, talentId: string, token: string) =>
    http().post("/v1/invitations").set(auth(token)).send({ roleId, talentId });

  // ===========================================================================
  // Which roles are listed
  // ===========================================================================

  it("lists only the caller's own open roles: newest project first, roles in creation order", async () => {
    const producer = await makeProducer();
    const other = await makeProducer();
    const talent = await makeTalent();

    const older = await makeProject(producer.producerId, {
      title: "Older call",
      createdAt: new Date(Date.now() - 5 * DAY_MS),
      roles: [
        { title: "Open in older" },
        { title: "Closed", closedAt: new Date() },
      ],
    });
    const newer = await makeProject(producer.producerId, {
      title: "Newer call",
      createdAt: new Date(Date.now() - 1 * DAY_MS),
      roles: [{ title: "First" }, { title: "Second" }],
    });
    // Deadline day over, but the hourly sweep has not closed it yet.
    await makeProject(producer.producerId, {
      title: "Past deadline",
      createdAt: new Date(),
      applyDeadline: new Date(Date.now() - 3 * DAY_MS),
      roles: [{ title: "Lapsed" }],
    });
    await makeProject(producer.producerId, {
      title: "Draft",
      status: "DRAFT",
      roles: [{ title: "Not live" }],
    });
    await makeProject(other.producerId, {
      title: "Someone else's",
      roles: [{ title: "Not mine" }],
    });

    const res = await inviteRoles(talent.talentId, producer.token).expect(200);

    expect(res.body.talentId).toBe(talent.talentId);
    expect(res.body.canInvite).toBe(true);
    expect(
      res.body.items.map((item: { roleTitle: string }) => item.roleTitle),
    ).toEqual(["First", "Second", "Open in older"]);
    expect(res.body.items[0]).toEqual({
      roleId: newer.roleIds[0],
      roleTitle: "First",
      projectId: newer.projectId,
      projectTitle: "Newer call",
      category: "ACTOR",
      relation: "NONE",
      applicationId: null,
      invitedAt: null,
    });
    expect(res.body.items[2]).toMatchObject({
      roleId: older.roleIds[0],
      projectId: older.projectId,
      projectTitle: "Older call",
    });
  });

  it("answers an empty list when the producer has no open role", async () => {
    const producer = await makeProducer();
    const talent = await makeTalent();
    const res = await inviteRoles(talent.talentId, producer.token).expect(200);
    expect(res.body).toEqual({
      talentId: talent.talentId,
      canInvite: true,
      items: [],
    });
  });

  // ===========================================================================
  // The relation per role
  // ===========================================================================

  it("marks APPLIED (with applicationId), INVITED (with invitedAt) and NONE", async () => {
    const producer = await makeProducer();
    const talent = await makeTalent();
    const {
      roleIds: [applied, invited, none, invitedThenApplied, withdrawn],
    } = await makeProject(producer.producerId, {
      roles: [
        { title: "Applied" },
        { title: "Invited" },
        { title: "None" },
        { title: "Invited then applied" },
        { title: "Withdrawn" },
      ],
    });

    const application = await http()
      .post(`/v1/roles/${applied}/applications`)
      .set(auth(talent.token))
      .send({})
      .expect(201);
    const invitation = await invite(
      invited,
      talent.talentId,
      producer.token,
    ).expect(201);
    // Invited, then the talent applied: the invitation is ACCEPTED and the
    // role reads APPLIED.
    await invite(invitedThenApplied, talent.talentId, producer.token).expect(
      201,
    );
    const accepted = await http()
      .post(`/v1/roles/${invitedThenApplied}/applications`)
      .set(auth(talent.token))
      .send({})
      .expect(201);
    // Any application status counts, a withdrawn one included.
    const left = await prisma.application.create({
      data: {
        talentId: talent.talentId,
        roleId: withdrawn,
        selectedMediaIds: [],
        status: "WITHDRAWN",
      },
    });

    const res = await inviteRoles(talent.talentId, producer.token).expect(200);
    const byRole = new Map(
      res.body.items.map((item: { roleId: string }) => [item.roleId, item]),
    );

    expect(byRole.get(applied)).toMatchObject({
      relation: "APPLIED",
      applicationId: application.body.id,
      invitedAt: null,
    });
    expect(byRole.get(invited)).toMatchObject({
      relation: "INVITED",
      applicationId: null,
      invitedAt: invitation.body.createdAt,
    });
    expect(byRole.get(none)).toMatchObject({
      relation: "NONE",
      applicationId: null,
      invitedAt: null,
    });
    expect(byRole.get(invitedThenApplied)).toMatchObject({
      relation: "APPLIED",
      applicationId: accepted.body.id,
      invitedAt: null,
    });
    expect(byRole.get(withdrawn)).toMatchObject({
      relation: "APPLIED",
      applicationId: left.id,
      invitedAt: null,
    });
  });

  // ===========================================================================
  // The gate (GET /v1/talents/:id) and canInvite
  // ===========================================================================

  it("shows a non-PUBLIC applicant with canInvite false, and POST refuses the invite", async () => {
    const producer = await makeProducer();
    const talent = await makeTalent("APPLICATIONS_ONLY");
    const {
      roleIds: [appliedRole, otherRole],
    } = await makeProject(producer.producerId, {
      roles: [{ title: "Applied" }, { title: "Other" }],
    });
    const application = await prisma.application.create({
      data: {
        talentId: talent.talentId,
        roleId: appliedRole,
        selectedMediaIds: [],
      },
    });

    const res = await inviteRoles(talent.talentId, producer.token).expect(200);
    expect(res.body.canInvite).toBe(false);
    expect(res.body.items).toEqual([
      expect.objectContaining({
        roleId: appliedRole,
        relation: "APPLIED",
        applicationId: application.id,
      }),
      expect.objectContaining({ roleId: otherRole, relation: "NONE" }),
    ]);

    const refused = await invite(
      otherRole,
      talent.talentId,
      producer.token,
    ).expect(404);
    expect(refused.body.code).toBe("NOT_FOUND");
  });

  it("answers a producer the talent blocked 404 TALENT_PROFILE_UNAVAILABLE, like the profile read", async () => {
    const producer = await makeProducer();
    const talent = await makeTalent("PUBLIC", [producer.producerId]);
    await makeProject(producer.producerId, { roles: [{ title: "Lead" }] });

    const res = await inviteRoles(talent.talentId, producer.token).expect(404);
    expect(res.body.code).toBe("TALENT_PROFILE_UNAVAILABLE");
    const profile = await http()
      .get(`/v1/talents/${talent.talentId}`)
      .set(auth(producer.token))
      .expect(404);
    expect(profile.body.code).toBe("TALENT_PROFILE_UNAVAILABLE");
  });

  it("answers a non-PUBLIC talent who never applied 404 TALENT_PROFILE_UNAVAILABLE, and an unknown id 404 NOT_FOUND", async () => {
    const producer = await makeProducer();
    const talent = await makeTalent("APPLICATIONS_ONLY");

    const hidden = await inviteRoles(talent.talentId, producer.token).expect(
      404,
    );
    expect(hidden.body.code).toBe("TALENT_PROFILE_UNAVAILABLE");
    const missing = await inviteRoles("no-such-talent", producer.token).expect(
      404,
    );
    expect(missing.body.code).toBe("NOT_FOUND");
  });

  it("applies the search lock like the profile read, unless the talent applied to the producer", async () => {
    const locked = await makeProducer({ canSearchTalent: false });
    const unverified = await makeProducer({
      canSearchTalent: false,
      verified: false,
    });
    const talent = await makeTalent();

    const notApproved = await inviteRoles(talent.talentId, locked.token).expect(
      403,
    );
    expect(notApproved.body.code).toBe("PRODUCER_NOT_APPROVED_FOR_SEARCH");
    const notVerified = await inviteRoles(
      talent.talentId,
      unverified.token,
    ).expect(403);
    expect(notVerified.body.code).toBe("PRODUCER_NOT_VERIFIED");

    const {
      roleIds: [roleId],
    } = await makeProject(locked.producerId, { roles: [{ title: "Lead" }] });
    await prisma.application.create({
      data: { talentId: talent.talentId, roleId, selectedMediaIds: [] },
    });
    const res = await inviteRoles(talent.talentId, locked.token).expect(200);
    expect(res.body.items).toEqual([
      expect.objectContaining({ roleId, relation: "APPLIED" }),
    ]);
  });

  it("is PRODUCER only, needs a producer profile and a talentId", async () => {
    const talent = await makeTalent();
    const asTalent = await inviteRoles(talent.talentId, talent.token).expect(
      403,
    );
    expect(asTalent.body.code).toBe("FORBIDDEN");

    const noProfile = await makeUser("PRODUCER");
    const res = await inviteRoles(talent.talentId, noProfile.token).expect(403);
    expect(res.body.code).toBe("FORBIDDEN");

    const producer = await makeProducer();
    await http()
      .get("/v1/invitations/roles")
      .set(auth(producer.token))
      .expect(400);
    await http()
      .get("/v1/invitations/roles?talentId=%20%20")
      .set(auth(producer.token))
      .expect(400);
    await http()
      .get(`/v1/invitations/roles?talentId=${talent.talentId}`)
      .expect(401);
  });

  // ===========================================================================
  // POST /v1/invitations — refusal reasons
  // ===========================================================================

  describe("POST /v1/invitations refusals", () => {
    const notAllowed = (reason: string) => ({
      status: 403,
      code: "INVITATION_NOT_ALLOWED",
      params: { reason },
    });

    it("ROLE_NOT_OPEN for a role whose apply deadline has passed", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const {
        roleIds: [roleId],
      } = await makeProject(producer.producerId, {
        applyDeadline: new Date(Date.now() - 3 * DAY_MS),
        roles: [{ title: "Lapsed" }],
      });

      const res = await invite(roleId, talent.talentId, producer.token).expect(
        403,
      );
      expect(res.body).toMatchObject(notAllowed("ROLE_NOT_OPEN"));
      expect(await prisma.invitation.count()).toBe(0);
    });

    it("ROLE_NOT_OPEN for a closed role", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const {
        roleIds: [roleId],
      } = await makeProject(producer.producerId, {
        roles: [{ title: "Closed", closedAt: new Date() }],
      });

      const res = await invite(roleId, talent.talentId, producer.token).expect(
        403,
      );
      expect(res.body).toMatchObject(notAllowed("ROLE_NOT_OPEN"));
    });

    it("ALREADY_APPLIED when the talent applied to the role", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const {
        roleIds: [roleId],
      } = await makeProject(producer.producerId, {
        roles: [{ title: "Lead" }],
      });
      await http()
        .post(`/v1/roles/${roleId}/applications`)
        .set(auth(talent.token))
        .send({})
        .expect(201);

      const res = await invite(roleId, talent.talentId, producer.token).expect(
        403,
      );
      expect(res.body).toMatchObject(notAllowed("ALREADY_APPLIED"));
    });

    it("ALREADY_INVITED on a repeat invite (no longer 409 INVITATION_EXISTS)", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const {
        roleIds: [roleId],
      } = await makeProject(producer.producerId, {
        roles: [{ title: "Lead" }],
      });
      await invite(roleId, talent.talentId, producer.token).expect(201);

      const res = await invite(roleId, talent.talentId, producer.token).expect(
        403,
      );
      expect(res.body).toMatchObject(notAllowed("ALREADY_INVITED"));
    });

    it("ALREADY_INVITED for every loser of parallel invites", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const {
        roleIds: [roleId],
      } = await makeProject(producer.producerId, {
        roles: [{ title: "Lead" }],
      });

      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          invite(roleId, talent.talentId, producer.token),
        ),
      );

      const statuses = results.map((res) => res.status).sort();
      expect(statuses).toEqual([201, 403, 403, 403, 403]);
      for (const res of results.filter((r) => r.status === 403)) {
        expect(res.body).toMatchObject(notAllowed("ALREADY_INVITED"));
      }
      expect(await prisma.invitation.count()).toBe(1);
    });

    it("still 404s another producer's role", async () => {
      const producer = await makeProducer();
      const other = await makeProducer();
      const talent = await makeTalent();
      const {
        roleIds: [roleId],
      } = await makeProject(other.producerId, { roles: [{ title: "Lead" }] });

      const res = await invite(roleId, talent.talentId, producer.token).expect(
        404,
      );
      expect(res.body.code).toBe("NOT_FOUND");
    });
  });
});
