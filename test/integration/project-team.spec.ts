// =============================================================================
// UX phase B6 — project team: members, invites, permission checks.
// -----------------------------------------------------------------------------
//   1. Invite lifecycle: create, list (owner and invitee), accept, decline,
//      revoke, resend (cooldown, send cap), expiry, the daily and team caps,
//      duplicates, an existing member or the owner, the wrong account.
//   2. No enumeration: the same answer for any address; a bell row only for a
//      producer who has proven it.
//   3. The permission matrix on every guarded route for owner, editor,
//      reviewer, viewer, a producer with no access, a talent and an admin.
//   4. A removal or a lower permission applies on the member's next request.
//   5. Lists (projects, stats, bookings, invite roles), team notes (a note
//      from before teams stays its author's), messages.
//   6. An unavailable owner (members read only), a deleted owner (no
//      access); a talent's block of a member's own producer (404 for that
//      member); the badge after a teammate's message; a member's client
//      links on leaving; ratings stay the booking's two parties.
//   7. Races: two accepts, accept vs revoke, invites at the cap, two invites
//      to one address.
//   8. Account closure ends the teams and a member's client links.
// =============================================================================
import request from "supertest";
import {
  ErrorCodes,
  PROJECT_INVITES_PER_DAY,
  PROJECT_TEAM_MAX,
  projectPermissionAllows,
  type ProjectAction,
  type ProjectMemberPermission,
  type ProjectPermission,
} from "@shared";

import { AppConfigService } from "../../src/config/config.service";
import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { BadgeRepository } from "../../src/modules/push/badge.repository";
import { AccountErasureService } from "../../src/modules/users/account-erasure.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

interface Person {
  token: string;
  userId: string;
  email: string;
}

interface Producer extends Person {
  companyName: string;
}

interface World {
  adminToken: string;
  owner: Producer;
  editor: Producer;
  reviewer: Producer;
  viewer: Producer;
  stranger: Producer;
  /** A talent who did not apply. */
  talent: Person & { talentId: string };
  applicant: Person & { talentId: string };
  projectId: string;
  roleId: string;
  applicationId: string;
  threadId: string;
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

describe("integration — project team (UX phase B6)", () => {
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
    ctx.email.clear();
    await prisma.clientLinkPick.deleteMany();
    await prisma.clientLinkSubmission.deleteMany();
    await prisma.clientLinkEntry.deleteMany();
    await prisma.clientLink.deleteMany();
    await prisma.applicationNote.deleteMany();
    await prisma.message.deleteMany();
    await prisma.thread.deleteMany();
    await prisma.booking.deleteMany();
    await prisma.notification.deleteMany();
    await prisma.invitation.deleteMany();
    await prisma.application.deleteMany();
    await prisma.projectInvite.deleteMany();
    await prisma.projectInviteEmailQuota.deleteMany();
    await prisma.projectMember.deleteMany();
    await prisma.role.deleteMany();
    await prisma.project.deleteMany();
    await prisma.producerProfile.deleteMany();
    await prisma.talentProfile.deleteMany();
    await prisma.refreshToken.deleteMany();
    await prisma.auditLog.deleteMany();
    await prisma.user.deleteMany();
  });

  const http = () => request(ctx.app.getHttpServer());
  const bearer = (token: string) => `Bearer ${token}`;
  const nextPhone = () => `+2010${String(30_000_000 + ++phoneSeq)}`;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

  async function admin(): Promise<string> {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        role: "ADMIN",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    return (await tokens.issuePair({ userId: user.id, role: "ADMIN" }))
      .accessToken;
  }

  /** A producer account; `verified` proves the email, `profile` finishes it. */
  async function producer(
    label: string,
    opts: { verified?: boolean; profile?: boolean; locale?: string } = {},
  ): Promise<Producer> {
    const email = `${label}@example.com`;
    const companyName = `${label} studio`;
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        email,
        emailVerifiedAt: opts.verified === false ? null : new Date(),
        role: "PRODUCER",
        roleConfirmedAt: new Date(),
        locale: opts.locale ?? "en",
      },
    });
    if (opts.profile !== false) {
      await prisma.producerProfile.create({
        data: {
          userId: user.id,
          companyName,
          companyType: "PRODUCTION_HOUSE",
          city: "Cairo",
          governorate: "Cairo",
          verified: true,
        },
      });
    }
    const token = (
      await tokens.issuePair({ userId: user.id, role: "PRODUCER" })
    ).accessToken;
    return { token, userId: user.id, email, companyName };
  }

  async function talent(label: string): Promise<Person & { talentId: string }> {
    const email = `${label}@example.com`;
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        email,
        emailVerifiedAt: new Date(),
        role: "TALENT",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    const profile = await prisma.talentProfile.create({
      data: {
        userId: user.id,
        displayName: `Talent ${label}`,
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
    return { token, userId: user.id, email, talentId: profile.id };
  }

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

  /** A project that was never submitted (no moderation yet). */
  async function draftProject(owner: Producer, title: string): Promise<string> {
    const res = await http()
      .post("/v1/projects")
      .set("Authorization", bearer(owner.token))
      .send({
        title,
        type: "FILM",
        description: "A long enough description to satisfy the schema.",
        city: "Cairo",
        governorate: "Cairo",
        shootStart: "2027-04-15T00:00:00.000Z",
        shootEnd: "2027-04-30T00:00:00.000Z",
        applyDeadline: "2027-04-10T00:00:00.000Z",
      })
      .expect(201);
    return res.body.id as string;
  }

  /** A published project with one role, owned by `owner`. */
  async function liveProject(
    owner: Producer,
    adminToken: string,
    title = "Team Project",
  ): Promise<{ projectId: string; roleId: string }> {
    const project = await http()
      .post("/v1/projects")
      .set("Authorization", bearer(owner.token))
      .send({
        title,
        type: "FILM",
        description: "A long enough description to satisfy the schema.",
        city: "Cairo",
        governorate: "Cairo",
        shootStart: "2027-04-15T00:00:00.000Z",
        shootEnd: "2027-04-30T00:00:00.000Z",
        applyDeadline: "2027-04-10T00:00:00.000Z",
      })
      .expect(201);
    const role = await http()
      .post(`/v1/projects/${project.body.id}/roles`)
      .set("Authorization", bearer(owner.token))
      .send(ROLE_BODY)
      .expect(201);
    await http()
      .post(`/v1/projects/${project.body.id}/submit`)
      .set("Authorization", bearer(owner.token))
      .expect(201);
    await http()
      .post(`/v1/admin/projects/${project.body.id}/approve`)
      .set("Authorization", bearer(adminToken))
      .expect(200);
    return {
      projectId: project.body.id as string,
      roleId: role.body.id as string,
    };
  }

  async function apply(applicant: Person, roleId: string): Promise<string> {
    const res = await http()
      .post(`/v1/roles/${roleId}/applications`)
      .set("Authorization", bearer(applicant.token))
      .send({ selectedMediaIds: [], note: "Talent cover note" })
      .expect(201);
    return res.body.id as string;
  }

  async function addMember(
    projectId: string,
    member: Person,
    permission: ProjectMemberPermission,
  ): Promise<void> {
    await prisma.projectMember.create({
      data: { projectId, userId: member.userId, permission },
    });
  }

  /** Owner, three members, a stranger, a talent; one shortlisted applicant. */
  async function world(): Promise<World> {
    const adminToken = await admin();
    const owner = await producer("owner");
    const { projectId, roleId } = await liveProject(owner, adminToken);
    const [editor, reviewer, viewer, stranger] = await Promise.all([
      producer("editor"),
      producer("reviewer"),
      producer("viewer"),
      producer("stranger"),
    ]);
    await addMember(projectId, editor, "EDITOR");
    await addMember(projectId, reviewer, "REVIEWER");
    await addMember(projectId, viewer, "VIEWER");
    const applicant = await talent("applicant");
    const other = await talent("talent");
    const applicationId = await apply(applicant, roleId);
    await http()
      .post(`/v1/applications/${applicationId}/shortlist`)
      .set("Authorization", bearer(owner.token))
      .expect(200);
    await settle();
    const thread = await prisma.thread.findUniqueOrThrow({
      where: { applicationId },
    });
    return {
      adminToken,
      owner,
      editor,
      reviewer,
      viewer,
      stranger,
      talent: other,
      applicant,
      projectId,
      roleId,
      applicationId,
      threadId: thread.id,
    };
  }

  function invite(
    owner: Person,
    projectId: string,
    email: string,
    permission: ProjectMemberPermission = "EDITOR",
  ) {
    return http()
      .post(`/v1/projects/${projectId}/team/invites`)
      .set("Authorization", bearer(owner.token))
      .send({ email, permission });
  }

  const accept = (who: Person, inviteId: string) =>
    http()
      .post(`/v1/project-invites/${inviteId}/accept`)
      .set("Authorization", bearer(who.token));
  const decline = (who: Person, inviteId: string) =>
    http()
      .post(`/v1/project-invites/${inviteId}/decline`)
      .set("Authorization", bearer(who.token));
  const revoke = (owner: Person, projectId: string, inviteId: string) =>
    http()
      .delete(`/v1/projects/${projectId}/team/invites/${inviteId}`)
      .set("Authorization", bearer(owner.token));
  const resend = (owner: Person, projectId: string, inviteId: string) =>
    http()
      .post(`/v1/projects/${projectId}/team/invites/${inviteId}/resend`)
      .set("Authorization", bearer(owner.token));
  const team = (who: Person, projectId: string) =>
    http()
      .get(`/v1/projects/${projectId}/team`)
      .set("Authorization", bearer(who.token));
  const myInvites = (who: Person) =>
    http()
      .get("/v1/project-invites/me")
      .set("Authorization", bearer(who.token));

  /** Seed PENDING invites straight into the table (not by this owner). */
  async function seedPendingInvites(projectId: string, n: number) {
    await prisma.projectInvite.createMany({
      data: Array.from({ length: n }, (_, i) => ({
        projectId,
        email: `seeded-${i}@example.com`,
        permission: "VIEWER" as const,
        invitedByUserId: "seed",
        expiresAt: new Date(Date.now() + DAY),
      })),
    });
  }

  // ===========================================================================
  // 1. Invite lifecycle
  // ===========================================================================

  describe("invites", () => {
    it("invite, see it, accept it: the project joins the member's lists", async () => {
      const adminToken = await admin();
      const owner = await producer("owner");
      const { projectId } = await liveProject(owner, adminToken);
      const newcomer = await producer("newcomer", { locale: "ar" });

      const created = await invite(
        owner,
        projectId,
        "  NEWCOMER@Example.com ",
        "EDITOR",
      ).expect(201);
      expect(created.body).toMatchObject({
        projectId,
        email: "newcomer@example.com",
        permission: "EDITOR",
        status: "PENDING",
        sendCount: 1,
        respondedAt: null,
      });
      const inviteId = created.body.id as string;

      // Email in the invitee's language, bell row to their account.
      const emails = ctx.email.projectInvitesFor("newcomer@example.com");
      expect(emails).toEqual([
        {
          to: "newcomer@example.com",
          companyName: owner.companyName,
          projectTitle: "Team Project",
          permission: "EDITOR",
          locale: "ar",
          expiresInDays: 14,
        },
      ]);
      // The bell row is not waited for by the answer.
      await settle();
      const bell = await prisma.notification.findMany({
        where: { userId: newcomer.userId },
      });
      expect(bell.map((n) => n.type)).toEqual(["PROJECT_TEAM_INVITE"]);
      expect(bell[0]).toMatchObject({
        subjectType: "project",
        subjectId: projectId,
        actionRoute: "/project-invites",
      });

      const mine = await myInvites(newcomer).expect(200);
      expect(mine.body).toEqual({
        emailVerified: true,
        items: [
          {
            id: inviteId,
            projectId,
            projectTitle: "Team Project",
            ownerName: owner.companyName,
            ownerLogoUrl: null,
            permission: "EDITOR",
            invitedAt: created.body.createdAt,
            expiresAt: created.body.expiresAt,
          },
        ],
      });

      const before = await team(owner, projectId).expect(200);
      expect(before.body.invites).toHaveLength(1);
      expect(before.body.members).toEqual([]);

      const joined = await accept(newcomer, inviteId).expect(200);
      expect(joined.body).toMatchObject({
        id: projectId,
        myPermission: "EDITOR",
        ownerName: owner.companyName,
      });
      await settle();
      const joinedBell = await prisma.notification.findMany({
        where: { userId: owner.userId, type: "PROJECT_TEAM_JOINED" },
      });
      expect(joinedBell).toHaveLength(1);
      expect(joinedBell[0]?.actionRoute).toBe(`/projects/${projectId}/team`);

      const ownerView = await team(owner, projectId).expect(200);
      expect(ownerView.body).toMatchObject({
        projectId,
        myPermission: "OWNER",
        maxTeamSize: PROJECT_TEAM_MAX,
        owner: {
          userId: owner.userId,
          name: owner.companyName,
          permission: "OWNER",
        },
        invites: [],
      });
      expect(ownerView.body.members).toEqual([
        expect.objectContaining({
          userId: newcomer.userId,
          name: newcomer.companyName,
          permission: "EDITOR",
          email: "newcomer@example.com",
        }),
      ]);

      const memberView = await team(newcomer, projectId).expect(200);
      expect(memberView.body.myPermission).toBe("EDITOR");
      expect(memberView.body.invites).toBeNull();
      expect(memberView.body.members[0]).not.toHaveProperty("email");

      const listed = await http()
        .get("/v1/projects/me")
        .set("Authorization", bearer(newcomer.token))
        .expect(200);
      expect(listed.body).toEqual([
        expect.objectContaining({
          id: projectId,
          myPermission: "EDITOR",
          ownerName: owner.companyName,
        }),
      ]);
      const ownerList = await http()
        .get("/v1/projects/me")
        .set("Authorization", bearer(owner.token))
        .expect(200);
      expect(ownerList.body[0]).toMatchObject({ myPermission: "OWNER" });

      expect((await myInvites(newcomer).expect(200)).body.items).toEqual([]);
      const again = await accept(newcomer, inviteId).expect(409);
      expect(again.body.code).toBe(ErrorCodes.PROJECT_INVITE_NOT_PENDING);
      expect(again.body.params).toEqual({ status: "ACCEPTED" });
    });

    it("answers the same for any address; a bell row only for a proven producer", async () => {
      const adminToken = await admin();
      const owner = await producer("owner");
      const { projectId } = await liveProject(owner, adminToken);
      const unproven = await producer("unproven", { verified: false });
      const actor = await talent("actor");

      const answers = await Promise.all(
        ["nobody@example.com", "actor@example.com", "unproven@example.com"].map(
          (email) => invite(owner, projectId, email, "VIEWER"),
        ),
      );
      for (const res of answers) {
        expect(res.status).toBe(201);
        expect(Object.keys(res.body).sort()).toEqual(
          [
            "createdAt",
            "email",
            "expiresAt",
            "id",
            "lastSentAt",
            "permission",
            "projectId",
            "respondedAt",
            "sendCount",
            "status",
          ].sort(),
        );
      }
      for (const email of [
        "nobody@example.com",
        "actor@example.com",
        "unproven@example.com",
      ]) {
        expect(ctx.email.projectInvitesFor(email)).toHaveLength(1);
      }
      // No account: the owner's language.
      expect(ctx.email.projectInvitesFor("nobody@example.com")[0]?.locale).toBe(
        "en",
      );
      await settle();
      expect(
        await prisma.notification.count({
          where: { userId: { in: [unproven.userId, actor.userId] } },
        }),
      ).toBe(0);

      // An unproven address sees nothing and cannot answer.
      expect((await myInvites(unproven).expect(200)).body).toEqual({
        emailVerified: false,
        items: [],
      });
      const unprovenInvite = answers[2]?.body.id as string;
      expect(
        (await accept(unproven, unprovenInvite).expect(404)).body.code,
      ).toBe(ErrorCodes.NOT_FOUND);
      await decline(unproven, unprovenInvite).expect(404);
      // A talent cannot reach the routes at all.
      await accept(actor, answers[1]?.body.id as string).expect(403);
      await myInvites(actor).expect(403);
    });

    it("invite emails: no title before moderation, three a day per address from everyone, a proven owner", async () => {
      const owner = await producer("owner");
      const other = await producer("other");
      const drafts = [
        await draftProject(owner, "Draft one"),
        await draftProject(owner, "Draft two"),
        await draftProject(other, "Draft three"),
        await draftProject(other, "Draft four"),
      ];

      const first = await invite(owner, drafts[0]!, "target@example.com");
      expect(first.status).toBe(201);
      expect(ctx.email.projectInvitesFor("target@example.com")).toEqual([
        expect.objectContaining({
          companyName: owner.companyName,
          projectTitle: null,
        }),
      ]);

      // Three emails to one address a day, whoever sends them; past that
      // the invite is still made and the answer is the same.
      const rest = [
        await invite(owner, drafts[1]!, "target@example.com"),
        await invite(other, drafts[2]!, "target@example.com"),
        await invite(other, drafts[3]!, "target@example.com"),
      ];
      for (const res of rest) {
        expect(res.status).toBe(201);
        expect(res.body).toMatchObject({ status: "PENDING", sendCount: 1 });
      }
      expect(ctx.email.projectInvitesFor("target@example.com")).toHaveLength(3);
      expect(
        await prisma.projectInvite.count({
          where: { email: "target@example.com" },
        }),
      ).toBe(4);
      // Only a hash of the address is kept for the count.
      const quota = await prisma.projectInviteEmailQuota.findMany();
      expect(quota).toEqual([expect.objectContaining({ count: 4 })]);
      expect(JSON.stringify(quota)).not.toContain("target");

      // An owner who has not proven their own email cannot invite yet.
      const unproven = await producer("unproven", { verified: false });
      const theirs = await draftProject(unproven, "Unproven draft");
      const refused = await invite(
        unproven,
        theirs,
        "someone@example.com",
      ).expect(403);
      expect(refused.body.code).toBe(
        ErrorCodes.PROJECT_INVITE_EMAIL_UNVERIFIED,
      );
      expect(ctx.email.projectInvitesFor("someone@example.com")).toEqual([]);
    });

    it("refuses a duplicate, a current member, the owner and bad input", async () => {
      const adminToken = await admin();
      const owner = await producer("owner");
      const { projectId } = await liveProject(owner, adminToken);
      const member = await producer("member");
      await addMember(projectId, member, "REVIEWER");

      const first = await invite(owner, projectId, "dup@example.com").expect(
        201,
      );
      const dup = await invite(owner, projectId, "DUP@example.com").expect(409);
      expect(dup.body.code).toBe(ErrorCodes.PROJECT_INVITE_EXISTS);
      expect(dup.body.params).toEqual({ inviteId: first.body.id });

      const existing = await invite(
        owner,
        projectId,
        "member@example.com",
      ).expect(409);
      expect(existing.body.code).toBe(ErrorCodes.PROJECT_MEMBER_EXISTS);
      expect(existing.body.params).toEqual({ permission: "REVIEWER" });

      const self = await invite(owner, projectId, "owner@example.com").expect(
        409,
      );
      expect(self.body.code).toBe(ErrorCodes.PROJECT_MEMBER_EXISTS);
      expect(self.body.params).toEqual({ permission: "OWNER" });

      await invite(owner, projectId, "not-an-email").expect(400);
      await http()
        .post(`/v1/projects/${projectId}/team/invites`)
        .set("Authorization", bearer(owner.token))
        .send({ email: "ok@example.com", permission: "OWNER" })
        .expect(400);
      expect(await prisma.projectInvite.count({ where: { projectId } })).toBe(
        1,
      );
    });

    it("the wrong account gets 404; no producer profile gets 403", async () => {
      const adminToken = await admin();
      const owner = await producer("owner");
      const { projectId } = await liveProject(owner, adminToken);
      const other = await producer("other");
      const created = await invite(owner, projectId, "target@example.com");
      const inviteId = created.body.id as string;

      const wrong = await accept(other, inviteId).expect(404);
      expect(wrong.body.code).toBe(ErrorCodes.NOT_FOUND);
      await decline(other, inviteId).expect(404);
      expect((await myInvites(other).expect(200)).body.items).toEqual([]);
      await accept(other, "no-such-invite").expect(404);

      const unfinished = await producer("target", { profile: false });
      const noProfile = await accept(unfinished, inviteId).expect(403);
      expect(noProfile.body.code).toBe(ErrorCodes.PRODUCER_PROFILE_REQUIRED);
      // ... but it can see the invite, finish the profile, then accept.
      expect((await myInvites(unfinished).expect(200)).body.items).toHaveLength(
        1,
      );
      const row = await prisma.projectInvite.findUniqueOrThrow({
        where: { id: inviteId },
      });
      expect(row.status).toBe("PENDING");
    });

    it("decline, revoke and expiry close an invite", async () => {
      const adminToken = await admin();
      const owner = await producer("owner");
      const { projectId } = await liveProject(owner, adminToken);
      const invitee = await producer("invitee");

      // Declined: listed for the owner, final for everyone.
      const declined = await invite(owner, projectId, "invitee@example.com");
      await decline(invitee, declined.body.id as string).expect(204);
      const afterDecline = await team(owner, projectId).expect(200);
      expect(afterDecline.body.invites[0]).toMatchObject({
        id: declined.body.id,
        status: "DECLINED",
      });
      expect(
        (await accept(invitee, declined.body.id as string).expect(409)).body
          .params,
      ).toEqual({ status: "DECLINED" });
      expect(
        (await revoke(owner, projectId, declined.body.id as string).expect(409))
          .body.code,
      ).toBe(ErrorCodes.PROJECT_INVITE_NOT_PENDING);

      // Revoked: repeat is a no-op, the invitee can no longer answer.
      const revoked = await invite(owner, projectId, "invitee@example.com");
      await revoke(owner, projectId, revoked.body.id as string).expect(204);
      await revoke(owner, projectId, revoked.body.id as string).expect(204);
      expect(
        (await accept(invitee, revoked.body.id as string).expect(409)).body
          .params,
      ).toEqual({ status: "REVOKED" });
      expect(
        (await resend(owner, projectId, revoked.body.id as string).expect(409))
          .body.params,
      ).toEqual({ status: "REVOKED" });

      // Expired: reads EXPIRED, hidden from the invitee, cannot be accepted,
      // and a new invite to the address replaces it.
      const expiring = await invite(owner, projectId, "invitee@example.com");
      await prisma.projectInvite.update({
        where: { id: expiring.body.id as string },
        data: { expiresAt: new Date(Date.now() - MINUTE) },
      });
      const listed = await team(owner, projectId).expect(200);
      expect(
        listed.body.invites.find(
          (i: { id: string }) => i.id === expiring.body.id,
        ),
      ).toMatchObject({ status: "EXPIRED" });
      expect((await myInvites(invitee).expect(200)).body.items).toEqual([]);
      expect(
        (await accept(invitee, expiring.body.id as string).expect(409)).body
          .params,
      ).toEqual({ status: "EXPIRED" });
      const replacement = await invite(
        owner,
        projectId,
        "invitee@example.com",
      ).expect(201);
      const old = await prisma.projectInvite.findUniqueOrThrow({
        where: { id: expiring.body.id as string },
      });
      expect(old.status).toBe("EXPIRED");
      await accept(invitee, replacement.body.id as string).expect(200);
    });

    it("resend: a cooldown, a send cap, and an expired invite comes back", async () => {
      const adminToken = await admin();
      const owner = await producer("owner");
      const { projectId } = await liveProject(owner, adminToken);
      const created = await invite(owner, projectId, "later@example.com");
      const inviteId = created.body.id as string;

      const soon = await resend(owner, projectId, inviteId).expect(429);
      expect(soon.body.code).toBe(ErrorCodes.PROJECT_INVITE_SEND_LIMIT);
      expect(soon.body.params.reason).toBe("COOLDOWN");
      expect(soon.body.params.retryAfterSeconds).toBeGreaterThan(0);

      // Expired and out of the cooldown: a resend reopens it for 14 days.
      await prisma.projectInvite.update({
        where: { id: inviteId },
        data: {
          lastSentAt: new Date(Date.now() - 11 * MINUTE),
          expiresAt: new Date(Date.now() - MINUTE),
        },
      });
      const again = await resend(owner, projectId, inviteId).expect(200);
      expect(again.body).toMatchObject({ status: "PENDING", sendCount: 2 });
      expect(
        new Date(again.body.expiresAt as string).getTime(),
      ).toBeGreaterThan(Date.now() + 13 * DAY);
      expect(ctx.email.projectInvitesFor("later@example.com")).toHaveLength(2);

      await prisma.projectInvite.update({
        where: { id: inviteId },
        data: { sendCount: 5, lastSentAt: new Date(Date.now() - 11 * MINUTE) },
      });
      const capped = await resend(owner, projectId, inviteId).expect(429);
      expect(capped.body.params).toEqual({ reason: "MAX_SENDS", max: 5 });

      // Another project's invite id: 404.
      const second = await liveProject(owner, adminToken, "Second Project");
      await resend(owner, second.projectId, inviteId).expect(404);
      await revoke(owner, second.projectId, inviteId).expect(404);
    });

    it("caps new invites per owner per day and members + pending invites per project", async () => {
      const adminToken = await admin();
      const owner = await producer("owner");
      const { projectId } = await liveProject(owner, adminToken);

      // Team cap: members and pending invites (expired ones too) count.
      const member = await producer("member");
      await addMember(projectId, member, "VIEWER");
      await seedPendingInvites(projectId, PROJECT_TEAM_MAX - 2);
      await prisma.projectInvite.updateMany({
        where: { projectId, email: "seeded-0@example.com" },
        data: { expiresAt: new Date(Date.now() - MINUTE) },
      });
      await invite(owner, projectId, "last@example.com").expect(201);
      const full = await invite(owner, projectId, "over@example.com").expect(
        409,
      );
      expect(full.body.code).toBe(ErrorCodes.PROJECT_TEAM_FULL);
      expect(full.body.params).toEqual({ max: PROJECT_TEAM_MAX });
      const seeded = await prisma.projectInvite.findFirstOrThrow({
        where: { projectId, email: "seeded-1@example.com" },
      });
      await revoke(owner, projectId, seeded.id).expect(204);
      await invite(owner, projectId, "over@example.com").expect(201);

      // Daily cap: every invite this owner made in 24 hours counts, revoked
      // ones included.
      const other = await liveProject(owner, adminToken, "Other Project");
      await prisma.projectInvite.createMany({
        data: Array.from({ length: PROJECT_INVITES_PER_DAY - 2 }, (_, i) => ({
          projectId: other.projectId,
          email: `daily-${i}@example.com`,
          permission: "VIEWER" as const,
          status: "REVOKED" as const,
          invitedByUserId: owner.userId,
          expiresAt: new Date(Date.now() + DAY),
        })),
      });
      const daily = await invite(
        owner,
        other.projectId,
        "daily@example.com",
      ).expect(429);
      expect(daily.body.params).toEqual({
        reason: "DAILY",
        max: PROJECT_INVITES_PER_DAY,
      });
    });

    it("a permission change or a removal applies on the member's next request", async () => {
      const w = await world();
      const links = (who: Person) =>
        http()
          .get(`/v1/projects/${w.projectId}/client-links`)
          .set("Authorization", bearer(who.token));

      await links(w.editor).expect(200);
      const changed = await http()
        .patch(`/v1/projects/${w.projectId}/team/members/${w.editor.userId}`)
        .set("Authorization", bearer(w.owner.token))
        .send({ permission: "VIEWER" })
        .expect(200);
      expect(changed.body).toMatchObject({
        userId: w.editor.userId,
        permission: "VIEWER",
        email: "editor@example.com",
      });
      const denied = await links(w.editor).expect(403);
      expect(denied.body.code).toBe(ErrorCodes.PROJECT_PERMISSION_DENIED);
      expect(denied.body.params).toEqual({
        permission: "VIEWER",
        action: "CLIENT_LINK_MANAGE",
      });

      await http()
        .delete(`/v1/projects/${w.projectId}/team/members/${w.editor.userId}`)
        .set("Authorization", bearer(w.owner.token))
        .expect(204);
      await http()
        .get(`/v1/projects/${w.projectId}`)
        .set("Authorization", bearer(w.editor.token))
        .expect(404);
      await http()
        .get(`/v1/applications/${w.applicationId}`)
        .set("Authorization", bearer(w.editor.token))
        .expect(404);
      await team(w.editor, w.projectId).expect(404);
      const list = await http()
        .get("/v1/projects/me")
        .set("Authorization", bearer(w.editor.token))
        .expect(200);
      expect(list.body).toEqual([]);

      // Not a member any more: 404 for both changes.
      await http()
        .patch(`/v1/projects/${w.projectId}/team/members/${w.editor.userId}`)
        .set("Authorization", bearer(w.owner.token))
        .send({ permission: "EDITOR" })
        .expect(404);
      await http()
        .delete(`/v1/projects/${w.projectId}/team/members/${w.editor.userId}`)
        .set("Authorization", bearer(w.owner.token))
        .expect(404);
    });

    it("a member leaves with `me`; nobody else may remove or leave", async () => {
      const w = await world();
      const remove = (who: Person, target: string) =>
        http()
          .delete(`/v1/projects/${w.projectId}/team/members/${target}`)
          .set("Authorization", bearer(who.token));

      const notTheirs = await remove(w.editor, w.viewer.userId).expect(403);
      expect(notTheirs.body.params).toEqual({
        permission: "EDITOR",
        action: "TEAM_MANAGE",
      });
      const ownerLeaves = await remove(w.owner, "me").expect(403);
      expect(ownerLeaves.body.params).toEqual({
        permission: "OWNER",
        action: "TEAM_LEAVE",
      });
      await remove(w.stranger, "me").expect(404);

      await remove(w.viewer, "me").expect(204);
      await remove(w.reviewer, w.reviewer.userId).expect(204);
      const left = await team(w.owner, w.projectId).expect(200);
      expect(
        left.body.members.map((m: { userId: string }) => m.userId),
      ).toEqual([w.editor.userId]);
    });
  });

  // Decided 2026-12-22 (B6 with B3b): bringing back an archived draft is the
  // owner's call; an editor still submits drafts that were never archived.
  describe("archived drafts", () => {
    const submit = (who: Person, projectId: string) =>
      http()
        .post(`/v1/projects/${projectId}/submit`)
        .set("Authorization", bearer(who.token))
        .send({});

    it("refuses an editor's re-publish of an archived draft; the owner brings it back", async () => {
      const w = await world();
      const archived = await http()
        .post(`/v1/projects/${w.projectId}/archive`)
        .set("Authorization", bearer(w.owner.token))
        .expect(200);
      expect(archived.body).toMatchObject({
        status: "DRAFT",
        archivedAt: expect.any(String),
      });

      // Editors may archive nothing and bring back nothing.
      const archive = await http()
        .post(`/v1/projects/${w.projectId}/archive`)
        .set("Authorization", bearer(w.editor.token))
        .expect(403);
      expect(archive.body.code).toBe("PROJECT_PERMISSION_DENIED");
      const denied = await submit(w.editor, w.projectId).expect(403);
      expect(denied.body).toMatchObject({
        code: "PROJECT_PERMISSION_DENIED",
        params: { permission: "EDITOR", action: "PROJECT_SUBMIT" },
      });
      const row = await prisma.project.findUniqueOrThrow({
        where: { id: w.projectId },
      });
      expect(row.status).toBe("DRAFT");
      expect(row.archivedAt).not.toBeNull();

      // The editor may still edit the archived draft.
      await http()
        .patch(`/v1/projects/${w.projectId}`)
        .set("Authorization", bearer(w.editor.token))
        .send({ title: "Team Project, second cut" })
        .expect(200);

      const back = await submit(w.owner, w.projectId).expect(201);
      expect(back.body).toMatchObject({
        status: "PENDING_REVIEW",
        archivedAt: null,
      });
    });

    it("lets an editor submit a draft that was never archived", async () => {
      const owner = await producer("owner");
      const editor = await producer("editor");
      const projectId = await draftProject(owner, "Never archived");
      await http()
        .post(`/v1/projects/${projectId}/roles`)
        .set("Authorization", bearer(owner.token))
        .send(ROLE_BODY)
        .expect(201);
      await addMember(projectId, editor, "EDITOR");

      const res = await submit(editor, projectId).expect(201);
      expect(res.body).toMatchObject({
        status: "PENDING_REVIEW",
        archivedAt: null,
      });
    });
  });

  // Decided 2026-12-22 (B6 with B2): the producer-side pin is the owner's
  // inbox state, like read state. A member's pin or unpin writes nothing.
  describe("pins", () => {
    const pin = (who: Person, threadId: string) =>
      http()
        .post(`/v1/threads/${threadId}/pin`)
        .set("Authorization", bearer(who.token))
        .send({});
    const unpin = (who: Person, threadId: string) =>
      http()
        .delete(`/v1/threads/${threadId}/pin`)
        .set("Authorization", bearer(who.token));
    const pinnedAt = async (threadId: string) =>
      (
        await prisma.thread.findUniqueOrThrow({
          where: { id: threadId },
        })
      ).producerPinnedAt;

    it("answers a member's pin and unpin with 200, writes nothing and shows them no pin", async () => {
      const w = await world();

      const memberPin = await pin(w.editor, w.threadId).expect(200);
      expect(memberPin.body).toMatchObject({ pinned: false, pinnedAt: null });
      expect(await pinnedAt(w.threadId)).toBeNull();

      const ownerPin = await pin(w.owner, w.threadId).expect(200);
      expect(ownerPin.body).toMatchObject({ pinned: true });
      const at = await pinnedAt(w.threadId);
      expect(at).not.toBeNull();

      // The owner's pin is not the member's to see or undo.
      const memberView = await http()
        .get(`/v1/threads/${w.threadId}`)
        .set("Authorization", bearer(w.editor.token))
        .expect(200);
      expect(memberView.body).toMatchObject({ pinned: false, pinnedAt: null });
      const memberUnpin = await unpin(w.editor, w.threadId).expect(200);
      expect(memberUnpin.body).toMatchObject({ pinned: false });
      expect(await pinnedAt(w.threadId)).toEqual(at);

      // Reviewers and viewers have no thread access at all.
      await pin(w.reviewer, w.threadId).expect(403);
    });
  });

  // ===========================================================================
  // 2. The permission matrix
  // ===========================================================================

  describe("permission matrix", () => {
    type Persona =
      | "owner"
      | "editor"
      | "reviewer"
      | "viewer"
      | "stranger"
      | "talent"
      | "admin";
    const PERMISSION: Partial<Record<Persona, ProjectPermission>> = {
      owner: "OWNER",
      editor: "EDITOR",
      reviewer: "REVIEWER",
      viewer: "VIEWER",
    };

    /**
     * The world plus an offer, a fourth member nobody else is, the owner's
     * client link, the owner's note and a pending team invite.
     */
    type MatrixWorld = World & {
      bookingId: string;
      bystanderId: string;
      clientLinkId: string;
      ownerNoteId: string;
      inviteId: string;
    };

    interface Route {
      readonly name: string;
      readonly action: ProjectAction;
      readonly method: "get" | "post" | "patch" | "delete";
      readonly path: (w: MatrixWorld) => string;
      readonly body?: (w: World) => object;
      /** Thread routes are open to talents too: a non-participant gets 404. */
      readonly anyRole?: boolean;
    }

    const ROUTES: readonly Route[] = [
      // Reads.
      {
        name: "project",
        action: "PROJECT_VIEW",
        method: "get",
        path: (w) => `/v1/projects/${w.projectId}`,
      },
      {
        name: "project stats",
        action: "PROJECT_VIEW",
        method: "get",
        path: (w) => `/v1/projects/${w.projectId}/stats`,
      },
      {
        name: "mark seen",
        action: "APPLICATIONS_MARK_SEEN",
        method: "post",
        path: (w) => `/v1/projects/${w.projectId}/applications/seen`,
        body: () => ({}),
      },
      {
        name: "applicants",
        action: "APPLICANT_VIEW",
        method: "get",
        path: (w) => `/v1/projects/${w.projectId}/applications`,
      },
      {
        name: "applicant",
        action: "APPLICANT_VIEW",
        method: "get",
        path: (w) => `/v1/applications/${w.applicationId}`,
      },
      {
        name: "notes",
        action: "NOTE_VIEW",
        method: "get",
        path: (w) => `/v1/applications/${w.applicationId}/notes`,
      },
      {
        name: "booking",
        action: "BOOKING_VIEW",
        method: "get",
        path: (w) => `/v1/bookings/${w.bookingId}`,
      },
      {
        name: "team",
        action: "TEAM_VIEW",
        method: "get",
        path: (w) => `/v1/projects/${w.projectId}/team`,
      },
      {
        name: "client links",
        action: "CLIENT_LINK_MANAGE",
        method: "get",
        path: (w) => `/v1/projects/${w.projectId}/client-links`,
      },
      {
        name: "client link",
        action: "CLIENT_LINK_MANAGE",
        method: "get",
        path: (w) => `/v1/client-links/${w.clientLinkId}`,
      },
      {
        name: "thread",
        action: "MESSAGE",
        method: "get",
        path: (w) => `/v1/threads/${w.threadId}`,
        anyRole: true,
      },
      {
        name: "thread messages",
        action: "MESSAGE",
        method: "get",
        path: (w) => `/v1/threads/${w.threadId}/messages`,
        anyRole: true,
      },
      // Writes (only denials are sent here; allowed writes run below).
      {
        name: "edit project",
        action: "PROJECT_EDIT",
        method: "patch",
        path: (w) => `/v1/projects/${w.projectId}`,
        body: () => ({ title: "A renamed project" }),
      },
      {
        name: "cover upload",
        action: "PROJECT_EDIT",
        method: "post",
        path: (w) => `/v1/projects/${w.projectId}/cover-url`,
        body: () => ({ contentType: "image/jpeg", sizeBytes: 1000 }),
      },
      {
        name: "reopen applications",
        action: "PROJECT_EDIT",
        method: "post",
        path: (w) => `/v1/projects/${w.projectId}/reopen-applications`,
        body: () => ({ applyDeadline: "2027-04-12T00:00:00.000Z" }),
      },
      {
        name: "submit",
        action: "PROJECT_SUBMIT",
        method: "post",
        path: (w) => `/v1/projects/${w.projectId}/submit`,
        body: () => ({}),
      },
      {
        name: "close project",
        action: "PROJECT_CLOSE",
        method: "post",
        path: (w) => `/v1/projects/${w.projectId}/close`,
        body: () => ({}),
      },
      {
        name: "delete project",
        action: "PROJECT_DELETE",
        method: "delete",
        path: (w) => `/v1/projects/${w.projectId}`,
      },
      {
        name: "add role",
        action: "ROLE_EDIT",
        method: "post",
        path: (w) => `/v1/projects/${w.projectId}/roles`,
        body: () => ROLE_BODY,
      },
      {
        name: "edit role",
        action: "ROLE_EDIT",
        method: "patch",
        path: (w) => `/v1/roles/${w.roleId}`,
        body: () => ({ title: "A renamed role" }),
      },
      {
        name: "close role",
        action: "ROLE_EDIT",
        method: "post",
        path: (w) => `/v1/roles/${w.roleId}/close`,
        body: () => ({}),
      },
      {
        name: "reopen role",
        action: "ROLE_EDIT",
        method: "post",
        path: (w) => `/v1/roles/${w.roleId}/reopen`,
        body: () => ({}),
      },
      {
        name: "delete role",
        action: "ROLE_EDIT",
        method: "delete",
        path: (w) => `/v1/roles/${w.roleId}`,
      },
      {
        name: "shortlist",
        action: "APPLICANT_SHORTLIST",
        method: "post",
        path: (w) => `/v1/applications/${w.applicationId}/shortlist`,
        body: () => ({}),
      },
      {
        name: "unshortlist",
        action: "APPLICANT_DECIDE",
        method: "post",
        path: (w) => `/v1/applications/${w.applicationId}/unshortlist`,
        body: () => ({}),
      },
      {
        name: "reject",
        action: "APPLICANT_DECIDE",
        method: "post",
        path: (w) => `/v1/applications/${w.applicationId}/reject`,
        body: () => ({}),
      },
      {
        name: "bulk reject",
        action: "APPLICANT_DECIDE",
        method: "post",
        path: () => "/v1/applications/reject",
        body: (w) => ({ applicationIds: [w.applicationId] }),
      },
      {
        name: "add note",
        action: "NOTE_WRITE",
        method: "post",
        path: (w) => `/v1/applications/${w.applicationId}/notes`,
        body: () => ({ body: "Strong read" }),
      },
      {
        // A viewer is refused NOTE_WRITE before the author is looked at; the
        // reviewer's NOTE_DELETE_ANY refusal is in the team notes test.
        name: "delete a note",
        action: "NOTE_WRITE",
        method: "delete",
        path: (w) =>
          `/v1/applications/${w.applicationId}/notes/${w.ownerNoteId}`,
      },
      {
        name: "offer",
        action: "OFFER_SEND",
        method: "post",
        path: (w) => `/v1/applications/${w.applicationId}/book`,
        body: () => ({}),
      },
      {
        name: "cancel booking",
        action: "BOOKING_MANAGE",
        method: "post",
        path: (w) => `/v1/bookings/${w.bookingId}/cancel`,
        body: () => ({}),
      },
      {
        name: "complete booking",
        action: "BOOKING_MANAGE",
        method: "post",
        path: (w) => `/v1/bookings/${w.bookingId}/complete`,
        body: () => ({}),
      },
      {
        name: "invite talent",
        action: "TALENT_INVITE",
        method: "post",
        path: () => "/v1/invitations",
        body: (w) => ({ roleId: w.roleId, talentId: w.talent.talentId }),
      },
      {
        name: "create client link",
        action: "CLIENT_LINK_MANAGE",
        method: "post",
        path: (w) => `/v1/projects/${w.projectId}/client-links`,
        body: (w) => ({
          name: "For the director",
          roleId: w.roleId,
          applicationIds: [w.applicationId],
        }),
      },
      {
        name: "edit client link",
        action: "CLIENT_LINK_MANAGE",
        method: "patch",
        path: (w) => `/v1/client-links/${w.clientLinkId}`,
        body: () => ({ name: "Renamed link" }),
      },
      {
        name: "send message",
        action: "MESSAGE",
        method: "post",
        path: (w) => `/v1/threads/${w.threadId}/messages`,
        body: () => ({ body: "Hello from the team" }),
        anyRole: true,
      },
      {
        name: "mark thread read",
        action: "MESSAGE",
        method: "post",
        path: (w) => `/v1/threads/${w.threadId}/read`,
        body: () => ({}),
        anyRole: true,
      },
      {
        name: "team invite",
        action: "TEAM_MANAGE",
        method: "post",
        path: (w) => `/v1/projects/${w.projectId}/team/invites`,
        body: () => ({ email: "new@example.com", permission: "VIEWER" }),
      },
      {
        name: "resend team invite",
        action: "TEAM_MANAGE",
        method: "post",
        path: (w) =>
          `/v1/projects/${w.projectId}/team/invites/${w.inviteId}/resend`,
        body: () => ({}),
      },
      {
        name: "revoke team invite",
        action: "TEAM_MANAGE",
        method: "delete",
        path: (w) => `/v1/projects/${w.projectId}/team/invites/${w.inviteId}`,
      },
      {
        name: "change permission",
        action: "TEAM_MANAGE",
        method: "patch",
        path: (w) =>
          `/v1/projects/${w.projectId}/team/members/${w.bystanderId}`,
        body: () => ({ permission: "EDITOR" }),
      },
      {
        name: "remove member",
        action: "TEAM_MANAGE",
        method: "delete",
        path: (w) =>
          `/v1/projects/${w.projectId}/team/members/${w.bystanderId}`,
      },
    ];

    const READ_ACTIONS = new Set<ProjectAction>([
      "PROJECT_VIEW",
      "APPLICATIONS_MARK_SEEN",
      "APPLICANT_VIEW",
      "NOTE_VIEW",
      "BOOKING_VIEW",
      "TEAM_VIEW",
    ]);

    function send(route: Route, w: MatrixWorld, token: string) {
      const req = http()
        [route.method](route.path(w))
        .set("Authorization", bearer(token));
      return route.body ? req.send(route.body(w)) : req;
    }

    async function matrixWorld(): Promise<MatrixWorld> {
      const w = await world();
      const bystander = await producer("bystander");
      await addMember(w.projectId, bystander, "VIEWER");
      const asOwner = (path: string, body: object) =>
        http()
          .post(path)
          .set("Authorization", bearer(w.owner.token))
          .send(body)
          .expect(201);
      const offer = await asOwner(
        `/v1/applications/${w.applicationId}/book`,
        {},
      );
      const link = await asOwner(`/v1/projects/${w.projectId}/client-links`, {
        name: "Owner link",
        roleId: w.roleId,
        applicationIds: [w.applicationId],
      });
      const note = await asOwner(`/v1/applications/${w.applicationId}/notes`, {
        body: "Owner note",
      });
      const pending = await invite(w.owner, w.projectId, "pending@example.com");
      expect(pending.status).toBe(201);
      await settle();
      return {
        ...w,
        bookingId: offer.body.id as string,
        bystanderId: bystander.userId,
        clientLinkId: link.body.id as string,
        ownerNoteId: note.body.id as string,
        inviteId: pending.body.id as string,
      };
    }

    it("every route answers each caller as the matrix says (denials change nothing)", async () => {
      const w = await matrixWorld();
      const tokenOf: Record<Persona, string> = {
        owner: w.owner.token,
        editor: w.editor.token,
        reviewer: w.reviewer.token,
        viewer: w.viewer.token,
        stranger: w.stranger.token,
        talent: w.talent.token,
        admin: w.adminToken,
      };
      const failures: string[] = [];

      for (const route of ROUTES) {
        const reads = READ_ACTIONS.has(route.action) || route.method === "get";
        for (const persona of Object.keys(tokenOf) as Persona[]) {
          const permission = PERMISSION[persona];
          const allowed =
            permission !== undefined &&
            projectPermissionAllows(permission, route.action);
          // Allowed writes are exercised one by one below.
          if (allowed && !reads) continue;
          const res = await send(route, w, tokenOf[persona]);
          const label = `${route.name} as ${persona}: ${res.status} ${
            (res.body as { code?: string }).code ?? ""
          }`;
          let ok: boolean;
          if (allowed) {
            ok = res.status < 300;
          } else if (permission !== undefined) {
            ok =
              res.status === 403 &&
              res.body.code === ErrorCodes.PROJECT_PERMISSION_DENIED &&
              res.body.params?.action === route.action &&
              res.body.params?.permission === permission;
          } else if (persona === "stranger") {
            ok = res.status === 404 && res.body.code === ErrorCodes.NOT_FOUND;
          } else if (route.anyRole) {
            ok = res.status === 404 || res.status === 403;
          } else {
            ok = res.status === 403 && res.body.code === ErrorCodes.FORBIDDEN;
          }
          if (!ok) failures.push(label);
        }
      }
      expect(failures).toEqual([]);

      // Nothing a refused call could have written did land.
      const project = await prisma.project.findUniqueOrThrow({
        where: { id: w.projectId },
        include: { roles: true },
      });
      expect(project.title).toBe("Team Project");
      expect(project.status).toBe("PUBLISHED");
      expect(project.deletedAt).toBeNull();
      expect(project.roles).toHaveLength(1);
      expect(project.roles[0]?.closedAt).toBeNull();
      const app = await prisma.application.findUniqueOrThrow({
        where: { id: w.applicationId },
      });
      expect(app.status).toBe("SHORTLISTED");
      const booking = await prisma.booking.findUniqueOrThrow({
        where: { id: w.bookingId },
      });
      expect(booking.status).toBe("ISSUED");
      expect(await prisma.applicationNote.findMany()).toEqual([
        expect.objectContaining({ id: w.ownerNoteId }),
      ]);
      expect(await prisma.clientLink.findMany()).toEqual([
        expect.objectContaining({
          id: w.clientLinkId,
          name: "Owner link",
          disabledAt: null,
        }),
      ]);
      expect(await prisma.invitation.count()).toBe(0);
      expect(await prisma.projectInvite.findMany()).toEqual([
        expect.objectContaining({
          id: w.inviteId,
          status: "PENDING",
          sendCount: 1,
        }),
      ]);
      expect(await prisma.message.count({ where: { kind: "USER" } })).toBe(0);
      expect(
        await prisma.projectMember.findUniqueOrThrow({
          where: {
            projectId_userId: {
              projectId: w.projectId,
              userId: w.bystanderId,
            },
          },
        }),
      ).toMatchObject({ permission: "VIEWER" });
    });

    it("an editor runs the casting on the project's behalf", async () => {
      const w = await world();
      const as = (path: string, body: object = {}) =>
        http()
          .post(path)
          .set("Authorization", bearer(w.editor.token))
          .send(body);

      await as(`/v1/applications/${w.applicationId}/notes`, {
        body: "Editor note",
      }).expect(201);
      const link = await as(`/v1/projects/${w.projectId}/client-links`, {
        name: "For the director",
        roleId: w.roleId,
        applicationIds: [w.applicationId],
      });
      expect(link.status).toBe(201);
      const message = await as(`/v1/threads/${w.threadId}/messages`, {
        body: "Hello from the casting team",
      });
      expect(message.status).toBe(201);
      expect(message.body.message).toMatchObject({
        fromId: w.editor.userId,
        fromSide: "PRODUCER",
      });
      // The member's read writes nothing: the owner's unread state stays.
      const before = await prisma.thread.findUniqueOrThrow({
        where: { id: w.threadId },
      });
      const read = await as(`/v1/threads/${w.threadId}/read`).expect(200);
      expect(read.body.unreadCount).toBe(0);
      const after = await prisma.thread.findUniqueOrThrow({
        where: { id: w.threadId },
      });
      expect(after.producerLastReadAt).toEqual(before.producerLastReadAt);

      // The talent sees the project's side of the thread.
      const talentView = await http()
        .get(`/v1/threads/${w.threadId}/messages`)
        .set("Authorization", bearer(w.applicant.token))
        .expect(200);
      expect(
        talentView.body.items.find(
          (m: { fromId: string | null }) => m.fromId === w.editor.userId,
        ),
      ).toMatchObject({ fromSide: "PRODUCER" });

      // The offer is the project's: the owner's producer profile.
      const offer = await as(`/v1/applications/${w.applicationId}/book`);
      expect(offer.status).toBe(201);
      const booking = await prisma.booking.findUniqueOrThrow({
        where: { id: offer.body.id as string },
        include: { producer: true },
      });
      expect(booking.producer.userId).toBe(w.owner.userId);
      await as(`/v1/bookings/${booking.id}/cancel`, {}).expect(200);

      // Bookings and invite roles of the project are in the editor's lists.
      // (Viewing a talent stays each account's own rule: the search lock.)
      await prisma.producerProfile.updateMany({
        where: { userId: { in: [w.editor.userId, w.reviewer.userId] } },
        data: { canSearchTalent: true },
      });
      const bookings = await http()
        .get("/v1/bookings")
        .set("Authorization", bearer(w.editor.token))
        .expect(200);
      expect(bookings.body.items.map((b: { id: string }) => b.id)).toEqual([
        booking.id,
      ]);
      const roles = await http()
        .get(`/v1/invitations/roles?talentId=${w.talent.talentId}`)
        .set("Authorization", bearer(w.editor.token))
        .expect(200);
      expect(roles.body.items.map((r: { roleId: string }) => r.roleId)).toEqual(
        [w.roleId],
      );
      // A reviewer may not invite talent, so the list is empty for them.
      const reviewerRoles = await http()
        .get(`/v1/invitations/roles?talentId=${w.talent.talentId}`)
        .set("Authorization", bearer(w.reviewer.token))
        .expect(200);
      expect(reviewerRoles.body.items).toEqual([]);

      // Roles are the editor's to manage too (a closed role, no review).
      const closedRole = await as(`/v1/roles/${w.roleId}/close`);
      expect(closedRole.status).toBeLessThan(300);

      // But only the owner closes the project.
      await as(`/v1/projects/${w.projectId}/close`).expect(403);
      await http()
        .post(`/v1/projects/${w.projectId}/close`)
        .set("Authorization", bearer(w.owner.token))
        .send({})
        .expect(200);
    });

    it("a reviewer shortlists and writes notes; every member reads the lists", async () => {
      const w = await world();
      const second = await talent("second");
      const secondApp = await apply(second, w.roleId);

      await http()
        .post(`/v1/applications/${secondApp}/shortlist`)
        .set("Authorization", bearer(w.reviewer.token))
        .expect(200);
      await http()
        .post(`/v1/applications/${secondApp}/unshortlist`)
        .set("Authorization", bearer(w.reviewer.token))
        .expect(403);

      for (const member of [w.editor, w.reviewer, w.viewer]) {
        const listed = await http()
          .get("/v1/projects/me")
          .set("Authorization", bearer(member.token))
          .expect(200);
        expect(listed.body.map((p: { id: string }) => p.id)).toEqual([
          w.projectId,
        ]);
        const stats = await http()
          .get("/v1/projects/me/stats")
          .set("Authorization", bearer(member.token))
          .expect(200);
        expect(
          stats.body.map((s: { projectId: string }) => s.projectId),
        ).toEqual([w.projectId]);
        const applicants = await http()
          .get(`/v1/projects/${w.projectId}/applications`)
          .set("Authorization", bearer(member.token))
          .expect(200);
        expect(applicants.body.items).toHaveLength(2);
      }
      const strangerList = await http()
        .get("/v1/projects/me")
        .set("Authorization", bearer(w.stranger.token))
        .expect(200);
      expect(strangerList.body).toEqual([]);
    });
  });

  // ===========================================================================
  // 3. Team notes
  // ===========================================================================

  it("notes are shared within the team; only the owner deletes a teammate's", async () => {
    const w = await world();
    const add = (who: Person, body: string) =>
      http()
        .post(`/v1/applications/${w.applicationId}/notes`)
        .set("Authorization", bearer(who.token))
        .send({ body })
        .expect(201);
    const ownerNote = await add(w.owner, "Owner note");
    const editorNote = await add(w.editor, "Editor note");
    const reviewerNote = await add(w.reviewer, "Reviewer note");

    const seen = await http()
      .get(`/v1/applications/${w.applicationId}/notes`)
      .set("Authorization", bearer(w.viewer.token))
      .expect(200);
    expect(
      seen.body.items.map(
        (n: { id: string; authorName: string; mine: boolean }) => [
          n.id,
          n.authorName,
          n.mine,
        ],
      ),
    ).toEqual([
      [reviewerNote.body.id, w.reviewer.companyName, false],
      [editorNote.body.id, w.editor.companyName, false],
      [ownerNote.body.id, w.owner.companyName, false],
    ]);
    const applicant = await http()
      .get(`/v1/applications/${w.applicationId}`)
      .set("Authorization", bearer(w.viewer.token))
      .expect(200);
    expect(applicant.body.noteCount).toBe(3);

    await http()
      .post(`/v1/applications/${w.applicationId}/notes`)
      .set("Authorization", bearer(w.viewer.token))
      .send({ body: "Viewer note" })
      .expect(403);
    const deleteNote = (who: Person, noteId: string) =>
      http()
        .delete(`/v1/applications/${w.applicationId}/notes/${noteId}`)
        .set("Authorization", bearer(who.token));
    const notMine = await deleteNote(w.reviewer, ownerNote.body.id).expect(403);
    expect(notMine.body.params).toEqual({
      permission: "REVIEWER",
      action: "NOTE_DELETE_ANY",
    });
    const editorTries = await deleteNote(w.editor, reviewerNote.body.id).expect(
      403,
    );
    expect(editorTries.body.params).toEqual({
      permission: "EDITOR",
      action: "NOTE_DELETE_ANY",
    });
    const viewerTries = await deleteNote(w.viewer, ownerNote.body.id).expect(
      403,
    );
    expect(viewerTries.body.params).toEqual({
      permission: "VIEWER",
      action: "NOTE_WRITE",
    });
    await http()
      .delete(
        `/v1/applications/${w.applicationId}/notes/${reviewerNote.body.id}`,
      )
      .set("Authorization", bearer(w.reviewer.token))
      .expect(204);
    await http()
      .delete(`/v1/applications/${w.applicationId}/notes/${editorNote.body.id}`)
      .set("Authorization", bearer(w.owner.token))
      .expect(204);
    await http()
      .get(`/v1/applications/${w.applicationId}/notes`)
      .set("Authorization", bearer(w.stranger.token))
      .expect(404);

    // The talent never sees a note.
    const mine = await http()
      .get("/v1/applications/me")
      .set("Authorization", bearer(w.applicant.token))
      .expect(200);
    expect(JSON.stringify(mine.body)).not.toContain("Owner note");
  });

  it("a note written before teams stays its author's: members neither see, count nor delete it", async () => {
    const w = await world();
    // What the migration leaves on a note that existed before teams.
    const before = await prisma.applicationNote.create({
      data: {
        applicationId: w.applicationId,
        authorUserId: w.owner.userId,
        body: "Written before teams",
        teamVisible: false,
      },
    });
    const add = (who: Person, body: string) =>
      http()
        .post(`/v1/applications/${w.applicationId}/notes`)
        .set("Authorization", bearer(who.token))
        .send({ body })
        .expect(201);
    const ownerNote = await add(w.owner, "Owner note");
    const editorNote = await add(w.editor, "Editor note");
    expect(ownerNote.body.teamVisible).toBe(true);
    expect(editorNote.body.teamVisible).toBe(true);

    const notesOf = async (who: Person) =>
      (
        await http()
          .get(`/v1/applications/${w.applicationId}/notes`)
          .set("Authorization", bearer(who.token))
          .expect(200)
      ).body.items.map((n: { id: string; teamVisible: boolean }) => [
        n.id,
        n.teamVisible,
      ]);
    const countsOf = async (who: Person) => {
      const one = await http()
        .get(`/v1/applications/${w.applicationId}`)
        .set("Authorization", bearer(who.token))
        .expect(200);
      const list = await http()
        .get(`/v1/projects/${w.projectId}/applications`)
        .set("Authorization", bearer(who.token))
        .expect(200);
      const row = list.body.items.find(
        (a: { id: string }) => a.id === w.applicationId,
      );
      return [one.body.noteCount, row.noteCount];
    };

    // Every member: the two team notes only.
    for (const member of [w.editor, w.reviewer, w.viewer]) {
      expect(await notesOf(member)).toEqual([
        [editorNote.body.id, true],
        [ownerNote.body.id, true],
      ]);
      expect(await countsOf(member)).toEqual([2, 2]);
    }
    // The owner, who wrote it: all three.
    expect(await notesOf(w.owner)).toEqual([
      [editorNote.body.id, true],
      [ownerNote.body.id, true],
      [before.id, false],
    ]);
    expect(await countsOf(w.owner)).toEqual([3, 3]);

    // A member reaching for it gets the missing note's 404, even one who
    // may delete their own notes; the note stays.
    for (const member of [w.editor, w.reviewer]) {
      const res = await http()
        .delete(`/v1/applications/${w.applicationId}/notes/${before.id}`)
        .set("Authorization", bearer(member.token))
        .expect(404);
      expect(res.body.code).toBe(ErrorCodes.NOT_FOUND);
    }
    expect(
      await prisma.applicationNote.count({ where: { id: before.id } }),
    ).toBe(1);
    await http()
      .delete(`/v1/applications/${w.applicationId}/notes/${before.id}`)
      .set("Authorization", bearer(w.owner.token))
      .expect(204);
  });

  // ===========================================================================
  // 3b. The owner's standing, blocks, the badge, links and ratings
  // ===========================================================================

  describe("the owner's standing", () => {
    const get = (who: Person, path: string) =>
      http().get(path).set("Authorization", bearer(who.token));

    it.each([["suspended"], ["hidden by moderation"]])(
      "owner %s: members keep the reads, every other action is 403 PROJECT_OWNER_UNAVAILABLE",
      async (how) => {
        const w = await world();
        if (how === "suspended") {
          await prisma.user.update({
            where: { id: w.owner.userId },
            data: { suspendedAt: new Date() },
          });
        } else {
          await prisma.producerProfile.update({
            where: { userId: w.owner.userId },
            data: { hiddenAt: new Date() },
          });
        }

        for (const path of [
          `/v1/projects/${w.projectId}`,
          `/v1/projects/${w.projectId}/applications`,
          `/v1/applications/${w.applicationId}`,
          `/v1/applications/${w.applicationId}/notes`,
          `/v1/projects/${w.projectId}/team`,
        ]) {
          const res = await get(w.editor, path);
          expect([path, res.status]).toEqual([path, 200]);
        }
        const listed = await get(w.viewer, "/v1/projects/me").expect(200);
        expect(listed.body.map((p: { id: string }) => p.id)).toEqual([
          w.projectId,
        ]);

        // Built on demand: supertest starts listening when a request is made.
        const refused: Array<[string, () => request.Test, ProjectAction]> = [
          [
            "note",
            () =>
              http()
                .post(`/v1/applications/${w.applicationId}/notes`)
                .set("Authorization", bearer(w.editor.token))
                .send({ body: "Editor note" }),
            "NOTE_WRITE",
          ],
          [
            "edit",
            () =>
              http()
                .patch(`/v1/projects/${w.projectId}`)
                .set("Authorization", bearer(w.editor.token))
                .send({ title: "A renamed project" }),
            "PROJECT_EDIT",
          ],
          [
            "offer",
            () =>
              http()
                .post(`/v1/applications/${w.applicationId}/book`)
                .set("Authorization", bearer(w.editor.token))
                .send({}),
            "OFFER_SEND",
          ],
          [
            "client link",
            () =>
              http()
                .post(`/v1/projects/${w.projectId}/client-links`)
                .set("Authorization", bearer(w.editor.token))
                .send({
                  name: "For the director",
                  roleId: w.roleId,
                  applicationIds: [w.applicationId],
                }),
            "CLIENT_LINK_MANAGE",
          ],
          [
            "thread",
            () => get(w.editor, `/v1/threads/${w.threadId}`),
            "MESSAGE",
          ],
          [
            "message",
            () =>
              http()
                .post(`/v1/threads/${w.threadId}/messages`)
                .set("Authorization", bearer(w.editor.token))
                .send({ body: "Hello from the team" }),
            "MESSAGE",
          ],
        ];
        for (const [name, send, action] of refused) {
          const res = await send();
          expect([name, res.status, res.body.code, res.body.params]).toEqual([
            name,
            403,
            ErrorCodes.PROJECT_OWNER_UNAVAILABLE,
            { action },
          ]);
        }
        // A member's own permission still answers first.
        const viewerOffer = await http()
          .post(`/v1/applications/${w.applicationId}/book`)
          .set("Authorization", bearer(w.viewer.token))
          .send({})
          .expect(403);
        expect(viewerOffer.body.code).toBe(
          ErrorCodes.PROJECT_PERMISSION_DENIED,
        );

        // Nothing landed; a member may still leave.
        expect(await prisma.applicationNote.count()).toBe(0);
        expect(await prisma.clientLink.count()).toBe(0);
        expect(await prisma.booking.count()).toBe(0);
        expect(await prisma.message.count({ where: { kind: "USER" } })).toBe(0);
        await http()
          .delete(`/v1/projects/${w.projectId}/team/members/me`)
          .set("Authorization", bearer(w.viewer.token))
          .expect(204);
      },
    );

    it("owner deleted: members lose the project (404) and it leaves their lists", async () => {
      const w = await world();
      await prisma.user.update({
        where: { id: w.owner.userId },
        data: { deletedAt: new Date() },
      });
      await get(w.editor, `/v1/projects/${w.projectId}`).expect(404);
      await get(w.editor, `/v1/applications/${w.applicationId}`).expect(404);
      await get(w.viewer, `/v1/projects/${w.projectId}/team`).expect(404);
      expect((await get(w.editor, "/v1/projects/me").expect(200)).body).toEqual(
        [],
      );
    });
  });

  it("a talent who blocked a member's own producer is out of that member's sight; the owner's rule is unchanged", async () => {
    const w = await world();
    const offer = await http()
      .post(`/v1/applications/${w.applicationId}/book`)
      .set("Authorization", bearer(w.owner.token))
      .send({})
      .expect(201);
    const makeLink = (who: Person) =>
      http()
        .post(`/v1/projects/${w.projectId}/client-links`)
        .set("Authorization", bearer(who.token))
        .send({
          name: "For the director",
          roleId: w.roleId,
          applicationIds: [w.applicationId],
        });
    const editorLink = await makeLink(w.editor).expect(201);
    const pagePath = new URL(editorLink.body.url as string).pathname;
    expect((await http().get(pagePath).expect(200)).text).toContain(
      "Talent applicant",
    );

    const editorProducer = await prisma.producerProfile.findUniqueOrThrow({
      where: { userId: w.editor.userId },
    });
    const blockEditor = (who: Person) =>
      http()
        .post("/v1/talents/me/block")
        .set("Authorization", bearer(who.token))
        .send({ producerId: editorProducer.id })
        .expect(200);
    await blockEditor(w.applicant);
    await settle();

    // The editor: 404 everywhere, out of the lists.
    const asEditor = (path: string) =>
      http().get(path).set("Authorization", bearer(w.editor.token));
    for (const path of [
      `/v1/applications/${w.applicationId}`,
      `/v1/applications/${w.applicationId}/notes`,
      `/v1/threads/${w.threadId}`,
      `/v1/threads/${w.threadId}/messages`,
      `/v1/bookings/${offer.body.id}`,
    ]) {
      const res = await asEditor(path);
      expect([path, res.status]).toEqual([path, 404]);
    }
    await http()
      .post(`/v1/threads/${w.threadId}/messages`)
      .set("Authorization", bearer(w.editor.token))
      .send({ body: "Hello" })
      .expect(404);
    await http()
      .post(`/v1/applications/${w.applicationId}/notes`)
      .set("Authorization", bearer(w.editor.token))
      .send({ body: "Editor note" })
      .expect(404);
    expect(
      (await asEditor(`/v1/projects/${w.projectId}/applications`).expect(200))
        .body.items,
    ).toEqual([]);
    expect((await asEditor("/v1/bookings").expect(200)).body.items).toEqual([]);

    // A new link with them is refused like any unusable id; the editor's
    // old link no longer shows them (the block is read live).
    const refused = await makeLink(w.editor).expect(400);
    expect(refused.body.code).toBe(ErrorCodes.CLIENT_LINK_APPLICATIONS_INVALID);
    expect((await http().get(pagePath)).text).not.toContain("Talent applicant");

    // The owner and the other members: unchanged.
    for (const who of [w.owner, w.reviewer]) {
      await http()
        .get(`/v1/applications/${w.applicationId}`)
        .set("Authorization", bearer(who.token))
        .expect(200);
    }
    await http()
      .get(`/v1/threads/${w.threadId}`)
      .set("Authorization", bearer(w.owner.token))
      .expect(200);
    const ownerLink = await makeLink(w.owner).expect(201);
    expect(
      (await http().get(new URL(ownerLink.body.url as string).pathname)).text,
    ).toContain("Talent applicant");

    // Invite-to-apply: refused for a talent who blocked the editor.
    await blockEditor(w.talent);
    const inviteBody = { roleId: w.roleId, talentId: w.talent.talentId };
    await http()
      .post("/v1/invitations")
      .set("Authorization", bearer(w.editor.token))
      .send(inviteBody)
      .expect(404);
    expect(await prisma.invitation.count()).toBe(0);
  });

  it("a teammate's message is not unread for the owner: the badge and the Messages tab agree", async () => {
    const w = await world();
    const badges = ctx.app.get(BadgeRepository);
    const bellFor = (userId: string) =>
      prisma.notification.count({
        where: { userId, readAt: null, type: { not: "MESSAGE_RECEIVED" } },
      });
    const threadsOf = (who: Person) =>
      http()
        .get("/v1/threads/me")
        .set("Authorization", bearer(who.token))
        .expect(200);

    await http()
      .post(`/v1/threads/${w.threadId}/read`)
      .set("Authorization", bearer(w.owner.token))
      .expect(200);
    await http()
      .post(`/v1/threads/${w.threadId}/read`)
      .set("Authorization", bearer(w.applicant.token))
      .expect(200);
    await http()
      .post(`/v1/threads/${w.threadId}/messages`)
      .set("Authorization", bearer(w.editor.token))
      .send({ body: "Hello from the casting team" })
      .expect(201);
    await settle();

    // The owner: no unread thread on either surface.
    const counted = await badges.countForUsers([
      w.owner.userId,
      w.applicant.userId,
    ]);
    expect(counted.get(w.owner.userId) ?? 0).toBe(
      await bellFor(w.owner.userId),
    );
    expect((await threadsOf(w.owner)).body.totalUnreadCount).toBe(0);
    const ownerCount = await http()
      .get("/v1/notifications/me/unread-count")
      .set("Authorization", bearer(w.owner.token))
      .expect(200);
    expect(ownerCount.body.badge).toBe(await bellFor(w.owner.userId));

    // The talent: one unread thread on both.
    expect(counted.get(w.applicant.userId)).toBe(
      (await bellFor(w.applicant.userId)) + 1,
    );
    expect((await threadsOf(w.applicant)).body.totalUnreadCount).toBe(1);
  });

  it("a member's client links go off when they leave; picks reach only someone who still manages links", async () => {
    const w = await world();
    const makeLink = async (who: Person, name: string) =>
      (
        await http()
          .post(`/v1/projects/${w.projectId}/client-links`)
          .set("Authorization", bearer(who.token))
          .send({ name, roleId: w.roleId, applicationIds: [w.applicationId] })
          .expect(201)
      ).body as { id: string; url: string };
    const pathOf = (link: { url: string }) => new URL(link.url).pathname;
    const pick = async (link: { id: string; url: string }) => {
      const entry = await prisma.clientLinkEntry.findFirstOrThrow({
        where: { linkId: link.id },
      });
      await http()
        .post(`${pathOf(link)}/picks`)
        .set("Accept", "application/json")
        .send({ picks: [{ entryId: entry.id, favourite: true }] })
        .expect(200);
      await settle();
    };
    const picksFor = (userId: string) =>
      prisma.notification.count({
        where: { userId, type: "CLIENT_PICKS_RECEIVED" },
      });

    const first = await makeLink(w.editor, "Editor link one");
    const second = await makeLink(w.editor, "Editor link two");
    const ownerLink = await makeLink(w.owner, "Owner link");

    // On the team with the permission: the creator hears of the picks.
    await pick(first);
    expect(await picksFor(w.editor.userId)).toBe(1);

    // Lowered to a reviewer: the picks land, nobody is told.
    await http()
      .patch(`/v1/projects/${w.projectId}/team/members/${w.editor.userId}`)
      .set("Authorization", bearer(w.owner.token))
      .send({ permission: "REVIEWER" })
      .expect(200);
    await pick(second);
    expect(await picksFor(w.editor.userId)).toBe(1);
    expect(await picksFor(w.owner.userId)).toBe(0);
    expect(
      await prisma.clientLinkSubmission.count({ where: { linkId: second.id } }),
    ).toBe(1);

    // Removed: every link they made goes off with them; the owner's stays.
    await http()
      .delete(`/v1/projects/${w.projectId}/team/members/${w.editor.userId}`)
      .set("Authorization", bearer(w.owner.token))
      .expect(204);
    const rows = await prisma.clientLink.findMany({
      where: { projectId: w.projectId },
    });
    const off = (id: string) => rows.find((r) => r.id === id)?.disabledAt;
    expect(off(first.id)).not.toBeNull();
    expect(off(second.id)).not.toBeNull();
    expect(off(ownerLink.id)).toBeNull();
    await http().get(pathOf(first)).expect(410);
    await http().get(pathOf(ownerLink)).expect(200);
  });

  it("ratings stay the booking's two parties: members get the stranger's 404", async () => {
    const w = await world();
    const offer = await http()
      .post(`/v1/applications/${w.applicationId}/book`)
      .set("Authorization", bearer(w.owner.token))
      .send({})
      .expect(201);
    const bookingId = offer.body.id as string;
    for (const who of [w.editor, w.viewer]) {
      await http()
        .get(`/v1/bookings/${bookingId}/ratings`)
        .set("Authorization", bearer(who.token))
        .expect(404);
      await http()
        .post(`/v1/bookings/${bookingId}/rating`)
        .set("Authorization", bearer(who.token))
        .send({ score: 5 })
        .expect(404);
    }
    await http()
      .get(`/v1/bookings/${bookingId}/ratings`)
      .set("Authorization", bearer(w.owner.token))
      .expect(200);
    expect(await prisma.rating.count()).toBe(0);
  });

  // ===========================================================================
  // 4. Races
  // ===========================================================================

  describe("races", () => {
    it("two accepts of one invite: one member, one 409", async () => {
      const adminToken = await admin();
      const owner = await producer("owner");
      const { projectId } = await liveProject(owner, adminToken);
      const invitee = await producer("invitee");
      const created = await invite(owner, projectId, "invitee@example.com");
      const inviteId = created.body.id as string;

      const results = await Promise.all([
        accept(invitee, inviteId),
        accept(invitee, inviteId),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await prisma.projectMember.count({ where: { projectId } })).toBe(
        1,
      );
      const row = await prisma.projectInvite.findUniqueOrThrow({
        where: { id: inviteId },
      });
      expect(row).toMatchObject({
        status: "ACCEPTED",
        acceptedUserId: invitee.userId,
      });
    });

    it("accept racing revoke: exactly one wins, and the rows agree", async () => {
      const adminToken = await admin();
      const owner = await producer("owner");
      const { projectId } = await liveProject(owner, adminToken);
      const invitee = await producer("invitee");

      for (let round = 0; round < 3; round += 1) {
        await prisma.projectMember.deleteMany({ where: { projectId } });
        await prisma.projectInvite.deleteMany({ where: { projectId } });
        const created = await invite(owner, projectId, "invitee@example.com");
        const inviteId = created.body.id as string;

        const [accepted, revoked] = await Promise.all([
          accept(invitee, inviteId),
          revoke(owner, projectId, inviteId),
        ]);
        const row = await prisma.projectInvite.findUniqueOrThrow({
          where: { id: inviteId },
        });
        const members = await prisma.projectMember.count({
          where: { projectId },
        });
        if (accepted.status === 200) {
          expect(revoked.status).toBe(409);
          expect(revoked.body.params).toEqual({ status: "ACCEPTED" });
          expect(row.status).toBe("ACCEPTED");
          expect(members).toBe(1);
        } else {
          expect(accepted.status).toBe(409);
          expect(accepted.body.params).toEqual({ status: "REVOKED" });
          expect(revoked.status).toBe(204);
          expect(row.status).toBe("REVOKED");
          expect(members).toBe(0);
        }
      }
    });

    it("invites racing for the last place: one gets it", async () => {
      const adminToken = await admin();
      const owner = await producer("owner");
      const { projectId } = await liveProject(owner, adminToken);
      await seedPendingInvites(projectId, PROJECT_TEAM_MAX - 1);

      const results = await Promise.all(
        ["a", "b", "c"].map((x) =>
          invite(owner, projectId, `race-${x}@example.com`),
        ),
      );
      expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
      for (const res of results.filter((r) => r.status === 409)) {
        expect(res.body.code).toBe(ErrorCodes.PROJECT_TEAM_FULL);
      }
      expect(
        await prisma.projectInvite.count({
          where: { projectId, status: "PENDING" },
        }),
      ).toBe(PROJECT_TEAM_MAX);
    });

    it("two invites to one address at once: one pending row", async () => {
      const adminToken = await admin();
      const owner = await producer("owner");
      const { projectId } = await liveProject(owner, adminToken);

      const results = await Promise.all([
        invite(owner, projectId, "same@example.com"),
        invite(owner, projectId, "same@example.com"),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(
        await prisma.projectInvite.count({
          where: { projectId, email: "same@example.com", status: "PENDING" },
        }),
      ).toBe(1);
    });
  });

  // ===========================================================================
  // 5. Account closure
  // ===========================================================================

  it("closing an account leaves its teams alone for the 30-day window; the erase ends its memberships, teams, pending invites and a member's client links", async () => {
    const w = await world();
    await invite(w.owner, w.projectId, "pending@example.com").expect(201);
    const second = await liveProject(w.editor, w.adminToken, "Editor Project");
    await addMember(second.projectId, w.reviewer, "VIEWER");
    const memberLink = await http()
      .post(`/v1/projects/${w.projectId}/client-links`)
      .set("Authorization", bearer(w.editor.token))
      .send({
        name: "For the director",
        roleId: w.roleId,
        applicationIds: [w.applicationId],
      })
      .expect(201);

    // Update 5: the three close their accounts. For the 30-day window the
    // teams, invites and links stay as they are (a sign-in brings the
    // account back to them).
    for (const who of [w.viewer, w.owner, w.editor]) {
      await http()
        .delete("/v1/me")
        .set("Authorization", bearer(who.token))
        .expect(204);
    }
    expect(
      await prisma.projectMember.count({ where: { userId: w.viewer.userId } }),
    ).toBe(1);
    expect(
      await prisma.projectInvite.findFirstOrThrow({
        where: { projectId: w.projectId },
      }),
    ).toMatchObject({ status: "PENDING" });
    expect(
      (
        await prisma.clientLink.findUniqueOrThrow({
          where: { id: memberLink.body.id as string },
        })
      ).disabledAt,
    ).toBeNull();

    // Past the 30 days, the erase (switch on) ends them.
    const gone = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
    await prisma.user.updateMany({
      where: { id: { in: [w.viewer.userId, w.owner.userId, w.editor.userId] } },
      data: { deletedAt: gone },
    });
    const config = ctx.app.get(AppConfigService);
    const erasure = jest
      .spyOn(config, "accountDeletion", "get")
      .mockReturnValue({ requireReauth: false, erasureEnabled: true });
    try {
      await ctx.app.get(AccountErasureService).eraseDueAccounts(new Date());
    } finally {
      erasure.mockRestore();
    }
    for (const who of [w.viewer, w.owner, w.editor]) {
      expect(
        (await prisma.user.findUniqueOrThrow({ where: { id: who.userId } }))
          .erasedAt,
      ).not.toBeNull();
    }
    expect(
      await prisma.projectMember.count({ where: { userId: w.viewer.userId } }),
    ).toBe(0);
    expect(
      await prisma.projectMember.count({ where: { projectId: w.projectId } }),
    ).toBe(0);
    expect(
      await prisma.projectInvite.count({ where: { projectId: w.projectId } }),
    ).toBe(0);
    expect(
      await prisma.clientLink.count({
        where: { id: memberLink.body.id as string },
      }),
    ).toBe(0);
    // The reviewer's own account is untouched.
    expect(
      (
        await prisma.user.findUniqueOrThrow({
          where: { id: w.reviewer.userId },
        })
      ).deletedAt,
    ).toBeNull();
  });
});
