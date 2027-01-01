import request from "supertest";

import { TabBadges } from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// Update 5 — the numbers on the app's tabs.
//   GET  /v1/me/badges       { messages, roles, today, projects }
//   POST /v1/me/badges/seen  { tab: "roles" } | { tab: "projects", roleId? }
//
// Each number going up and going down by each of its rules:
//   messages  chats with an unread message (the inbox's unread=true list)
//   roles     pending invitations on roles not closed, after the list was
//             last opened
//   today     ISSUED offers waiting for the talent
//   projects  the cards' "N new" (producerSeenAt NULL, SUBMITTED) on
//             published projects the caller owns or is on the team of,
//             after the caller last cleared the tab
// =============================================================================

interface Party {
  userId: string;
  profileId: string;
  token: string;
}

interface World {
  owner: Party;
  member: Party;
  stranger: Party;
  talent: Party;
  talent2: Party;
  projectId: string;
  roleA: string;
  roleB: string;
  strangerRole: string;
}

let phoneSeq = 0;
const nextPhone = () =>
  `+2010779${String(20000 + phoneSeq++).padStart(5, "0")}`;

describe("integration — tab badges (Update 5)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let tokens: TokenService;

  const server = () => ctx.app.getHttpServer();

  async function cleanup(): Promise<void> {
    await prisma.message.deleteMany();
    await prisma.thread.deleteMany();
    await prisma.bookingAttention.deleteMany();
    await prisma.booking.deleteMany();
    await prisma.notification.deleteMany();
    await prisma.invitation.deleteMany();
    await prisma.application.deleteMany();
    await prisma.projectMember.deleteMany();
    await prisma.role.deleteMany();
    await prisma.project.deleteMany();
    await prisma.talentProducerBlock.deleteMany();
    await prisma.producerProfile.deleteMany();
    await prisma.talentProfile.deleteMany();
    await prisma.refreshToken.deleteMany();
    await prisma.auditLog.deleteMany();
    await prisma.user.deleteMany();
  }

  async function producer(companyName: string): Promise<Party> {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        role: "PRODUCER",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    const profile = await prisma.producerProfile.create({
      data: {
        userId: user.id,
        companyName,
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified: true,
      },
    });
    const pair = await tokens.issuePair({ userId: user.id, role: "PRODUCER" });
    return { userId: user.id, profileId: profile.id, token: pair.accessToken };
  }

  async function talent(name: string): Promise<Party> {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        role: "TALENT",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    const profile = await prisma.talentProfile.create({
      data: {
        userId: user.id,
        displayName: name,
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
    const pair = await tokens.issuePair({ userId: user.id, role: "TALENT" });
    return { userId: user.id, profileId: profile.id, token: pair.accessToken };
  }

  async function project(
    owner: Party,
    status: "PUBLISHED" | "CLOSED" = "PUBLISHED",
  ): Promise<string> {
    const row = await prisma.project.create({
      data: {
        producerId: owner.profileId,
        title: "Cairo Nights",
        type: "FILM",
        description: "A long enough description to satisfy the schema.",
        city: "Cairo",
        governorate: "Cairo",
        status,
        shootStart: new Date("2027-04-15T00:00:00.000Z"),
        shootEnd: new Date("2027-04-30T00:00:00.000Z"),
      },
    });
    return row.id;
  }

  async function role(projectId: string, title = "Lead"): Promise<string> {
    const row = await prisma.role.create({
      data: {
        projectId,
        title,
        category: "ACTOR",
        requiredSkills: [],
        dialects: [],
        payStatus: "PAID",
        payAmountEgp: 5000,
        description: "A meaty lead role with several primary scenes.",
      },
    });
    return row.id;
  }

  async function world(): Promise<World> {
    const owner = await producer("Mizan Studios");
    const member = await producer("Delta Casting");
    const stranger = await producer("Other House");
    const projectId = await project(owner);
    const roleA = await role(projectId, "Lead");
    const roleB = await role(projectId, "Support");
    await prisma.projectMember.create({
      data: { projectId, userId: member.userId, permission: "REVIEWER" },
    });
    const strangerRole = await role(await project(stranger));
    return {
      owner,
      member,
      stranger,
      talent: await talent("Sara Test"),
      talent2: await talent("Mona Test"),
      projectId,
      roleA,
      roleB,
      strangerRole,
    };
  }

  async function badges(party: Party): Promise<TabBadges> {
    const res = await request(server())
      .get("/v1/me/badges")
      .set("Authorization", `Bearer ${party.token}`)
      .expect(200);
    return TabBadges.parse(res.body);
  }

  async function seen(party: Party, body: object, status = 200) {
    const res = await request(server())
      .post("/v1/me/badges/seen")
      .set("Authorization", `Bearer ${party.token}`)
      .send(body)
      .expect(status);
    return res.body as TabBadges;
  }

  async function post(party: Party, path: string, body: object = {}) {
    return request(server())
      .post(path)
      .set("Authorization", `Bearer ${party.token}`)
      .send(body);
  }

  async function invite(
    w: World,
    roleId: string,
    to: Party,
    createdAt?: Date,
  ): Promise<string> {
    const row = await prisma.invitation.create({
      data: {
        roleId,
        talentId: to.profileId,
        producerId: w.owner.profileId,
        ...(createdAt ? { createdAt } : {}),
      },
    });
    return row.id;
  }

  async function apply(
    roleId: string,
    from: Party,
    extra: { status?: "SUBMITTED" | "SHORTLISTED"; createdAt?: Date } = {},
  ): Promise<string> {
    const row = await prisma.application.create({
      data: {
        roleId,
        talentId: from.profileId,
        selectedMediaIds: [],
        ...extra,
      },
    });
    return row.id;
  }

  async function offer(
    w: World,
    roleId: string,
    to: Party,
    extra: { replyBy?: Date } = {},
  ): Promise<{ bookingId: string; applicationId: string }> {
    const applicationId = await apply(roleId, to, { status: "SHORTLISTED" });
    const row = await prisma.booking.create({
      data: {
        applicationId,
        roleId,
        talentId: to.profileId,
        producerId: w.owner.profileId,
        agreedPayStatus: "PAID",
        agreedPayAmountEgp: 5000,
        ...extra,
      },
    });
    return { bookingId: row.id, applicationId };
  }

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    tokens = ctx.app.get(TokenService);
  });

  beforeEach(async () => {
    await cleanup();
  });

  afterAll(async () => {
    await cleanup();
    await ctx.close();
  });

  // --- Layout ----------------------------------------------------------------

  it("gives a talent messages, roles and today, and a producer messages and projects", async () => {
    const w = await world();
    expect(await badges(w.talent)).toEqual({
      messages: 0,
      roles: 0,
      today: 0,
      projects: null,
    });
    expect(await badges(w.owner)).toEqual({
      messages: 0,
      roles: null,
      today: null,
      projects: 0,
    });
  });

  it("gives an account with no profile yet zeroes in its role's layout", async () => {
    const user = await prisma.user.create({
      data: { phone: nextPhone(), role: "TALENT", locale: "en" },
    });
    const pair = await tokens.issuePair({ userId: user.id, role: "TALENT" });
    const res = await request(server())
      .get("/v1/me/badges")
      .set("Authorization", `Bearer ${pair.accessToken}`)
      .expect(200);
    expect(res.body).toEqual({
      messages: 0,
      roles: 0,
      today: 0,
      projects: null,
    });
  });

  it("refuses an unauthenticated read", async () => {
    await request(server()).get("/v1/me/badges").expect(401);
  });

  // --- Messages --------------------------------------------------------------

  it("counts chats with an unread message, not messages, and clears on read and mark all read", async () => {
    const w = await world();
    const appA = await apply(w.roleA, w.talent, { status: "SHORTLISTED" });
    const appB = await apply(w.roleB, w.talent, { status: "SHORTLISTED" });
    const threadA = await prisma.thread.create({
      data: {
        applicationId: appA,
        talentId: w.talent.profileId,
        producerId: w.owner.profileId,
      },
    });
    const threadB = await prisma.thread.create({
      data: {
        applicationId: appB,
        talentId: w.talent.profileId,
        producerId: w.owner.profileId,
      },
    });
    // Read once first, so the cached zero must be dropped by the sends.
    expect((await badges(w.talent)).messages).toBe(0);

    for (const body of ["Hello", "Are you free?"]) {
      expect(
        (await post(w.owner, `/v1/threads/${threadA.id}/messages`, { body }))
          .status,
      ).toBe(201);
    }
    expect((await badges(w.talent)).messages).toBe(1);
    // The sender's own messages never count for them.
    expect((await badges(w.owner)).messages).toBe(0);

    await post(w.owner, `/v1/threads/${threadB.id}/messages`, { body: "Hi" });
    expect((await badges(w.talent)).messages).toBe(2);

    expect(
      (await post(w.talent, `/v1/threads/${threadA.id}/read`)).status,
    ).toBe(200);
    expect((await badges(w.talent)).messages).toBe(1);

    expect((await post(w.talent, "/v1/threads/mark-all-read")).status).toBe(
      200,
    );
    expect((await badges(w.talent)).messages).toBe(0);

    // The talent replies: the producer now has one unread chat.
    await post(w.talent, `/v1/threads/${threadB.id}/messages`, {
      body: "Yes",
    });
    expect((await badges(w.owner)).messages).toBe(1);
  });

  it("leaves out closed chats and a talent's rejected-application chat, as the inbox does", async () => {
    const w = await world();
    const appA = await apply(w.roleA, w.talent, { status: "SHORTLISTED" });
    const appB = await apply(w.roleB, w.talent, { status: "SHORTLISTED" });
    const open = await prisma.thread.create({
      data: {
        applicationId: appA,
        talentId: w.talent.profileId,
        producerId: w.owner.profileId,
      },
    });
    const other = await prisma.thread.create({
      data: {
        applicationId: appB,
        talentId: w.talent.profileId,
        producerId: w.owner.profileId,
      },
    });
    for (const id of [open.id, other.id]) {
      await post(w.owner, `/v1/threads/${id}/messages`, { body: "Hello" });
    }
    expect((await badges(w.talent)).messages).toBe(2);

    // Rejected: hidden from the talent even before the listener closes it.
    await prisma.application.update({
      where: { id: appB },
      data: { status: "REJECTED" },
    });
    await prisma.thread.update({
      where: { id: open.id },
      data: { closedAt: new Date(), conversationStatus: "ARCHIVED" },
    });
    // Those two writes skip the service, so its 30 s cache is not dropped;
    // a new message on the hidden thread goes through the service (and
    // drops it) and must still not count.
    await post(w.owner, `/v1/threads/${other.id}/messages`, { body: "More" });
    const listed = await request(server())
      .get("/v1/threads/me?unread=true")
      .set("Authorization", `Bearer ${w.talent.token}`)
      .expect(200);
    expect(listed.body.items).toHaveLength(0);
    expect((await badges(w.talent)).messages).toBe(0);
  });

  // --- Roles -----------------------------------------------------------------

  it("counts pending invitations on roles not closed, and clears on seen", async () => {
    const w = await world();
    await invite(w, w.roleA, w.talent);
    await invite(w, w.roleB, w.talent);
    // A closed role and a deleted project's role never count.
    const closedRole = await role(w.projectId, "Closed");
    await prisma.role.update({
      where: { id: closedRole },
      data: { closedAt: new Date() },
    });
    await invite(w, closedRole, w.talent);
    const goneProject = await project(w.owner);
    const goneRole = await role(goneProject);
    await prisma.project.update({
      where: { id: goneProject },
      data: { deletedAt: new Date() },
    });
    await invite(w, goneRole, w.talent);
    expect((await badges(w.talent)).roles).toBe(2);

    const after = await seen(w.talent, { tab: "roles" });
    expect(after.roles).toBe(0);
    const stored = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: w.talent.profileId },
    });
    expect(stored.invitationsSeenAt).not.toBeNull();

    // One arriving after the list was opened counts again.
    const third = await role(w.projectId, "Third");
    await invite(w, third, w.talent, new Date(Date.now() + 1000));
    expect((await badges(w.talent)).roles).toBe(1);
  });

  it("takes an invitation off when it is declined, accepted or its role closes", async () => {
    const w = await world();
    const declined = await invite(w, w.roleA, w.talent);
    const accepted = await invite(w, w.roleB, w.talent);
    const roleC = await role(w.projectId, "Extra");
    await invite(w, roleC, w.talent);
    expect((await badges(w.talent)).roles).toBe(3);

    expect(
      (await post(w.talent, `/v1/invitations/${declined}/decline`)).status,
    ).toBe(201);
    expect((await badges(w.talent)).roles).toBe(2);

    // Applying marks the invitation ACCEPTED (the application listener's
    // write), which answers it.
    await prisma.invitation.update({
      where: { id: accepted },
      data: { status: "ACCEPTED", respondedAt: new Date() },
    });
    expect((await badges(w.talent)).roles).toBe(1);

    await prisma.role.update({
      where: { id: roleC },
      data: { closedAt: new Date() },
    });
    expect((await badges(w.talent)).roles).toBe(0);
  });

  // --- Today -----------------------------------------------------------------

  it("counts offers waiting for the talent until accepted, declined or cancelled", async () => {
    const w = await world();
    const a = await offer(w, w.roleA, w.talent);
    const b = await offer(w, w.roleB, w.talent);
    const roleC = await role(w.projectId, "Extra");
    const c = await offer(w, roleC, w.talent);
    // A reply-by day in the past does not end an offer: it still counts.
    const roleD = await role(w.projectId, "Late");
    await offer(w, roleD, w.talent, {
      replyBy: new Date("2026-01-01T00:00:00.000Z"),
    });
    expect((await badges(w.talent)).today).toBe(4);

    expect(
      (await post(w.talent, `/v1/bookings/${a.bookingId}/accept`)).status,
    ).toBe(200);
    expect((await badges(w.talent)).today).toBe(3);

    expect(
      (await post(w.talent, `/v1/bookings/${b.bookingId}/decline`, {})).status,
    ).toBe(200);
    expect((await badges(w.talent)).today).toBe(2);

    expect(
      (
        await post(w.owner, `/v1/bookings/${c.bookingId}/cancel`, {
          reason: "Schedule changed",
        })
      ).status,
    ).toBe(200);
    expect((await badges(w.talent)).today).toBe(1);

    // Today has nothing to mark seen: it is not a tab the seen call takes.
    await seen(w.talent, { tab: "today" }, 400);
  });

  // --- Projects --------------------------------------------------------------

  it("counts new applicants on published projects for the owner and the team, not a stranger", async () => {
    const w = await world();
    await apply(w.roleA, w.talent);
    await apply(w.roleB, w.talent2);
    // Shortlisted already: not waiting. A closed project: not live.
    const t3 = await talent("Nour Test");
    await apply(w.roleA, t3, { status: "SHORTLISTED" });
    const closedProject = await project(w.owner, "CLOSED");
    await apply(await role(closedProject), t3);
    // A role closed to new applicants still has applicants to decide on.
    const closedRole = await role(w.projectId, "Closed");
    await prisma.role.update({
      where: { id: closedRole },
      data: { closedAt: new Date() },
    });
    await apply(closedRole, t3);

    expect((await badges(w.owner)).projects).toBe(3);
    expect((await badges(w.member)).projects).toBe(3);
    expect((await badges(w.stranger)).projects).toBe(0);
  });

  it("takes an applicant off when shortlisted, rejected, withdrawn or opened", async () => {
    const w = await world();
    const a = await apply(w.roleA, w.talent);
    const b = await apply(w.roleB, w.talent);
    const c = await apply(w.roleA, w.talent2);
    const d = await apply(w.roleB, w.talent2);
    expect((await badges(w.owner)).projects).toBe(4);

    expect(
      (await post(w.owner, `/v1/applications/${a}/shortlist`)).status,
    ).toBe(200);
    expect((await badges(w.owner)).projects).toBe(3);

    expect((await post(w.owner, `/v1/applications/${b}/reject`)).status).toBe(
      200,
    );
    expect((await badges(w.owner)).projects).toBe(2);

    expect(
      (await post(w.talent2, `/v1/applications/${c}/withdraw`)).status,
    ).toBe(200);
    expect((await badges(w.owner)).projects).toBe(1);

    // Opening the application stamps producerSeenAt.
    await request(server())
      .get(`/v1/applications/${d}`)
      .set("Authorization", `Bearer ${w.owner.token}`)
      .expect(200);
    expect((await badges(w.owner)).projects).toBe(0);
  });

  it("clears a role's applicants for the whole team when seen with its roleId", async () => {
    const w = await world();
    const a = await apply(w.roleA, w.talent);
    await apply(w.roleB, w.talent2);
    expect((await badges(w.member)).projects).toBe(2);

    const after = await seen(w.member, { tab: "projects", roleId: w.roleA });
    expect(after.projects).toBe(1);
    // The project cards' "seen": the owner's number drops too.
    expect((await badges(w.owner)).projects).toBe(1);
    const stamped = await prisma.application.findUniqueOrThrow({
      where: { id: a },
    });
    expect(stamped.producerSeenAt).not.toBeNull();
  });

  it("clears only the caller's number when seen without a roleId, and stamps nothing", async () => {
    const w = await world();
    const a = await apply(w.roleA, w.talent);
    expect((await badges(w.owner)).projects).toBe(1);

    const after = await seen(w.owner, { tab: "projects" });
    expect(after.projects).toBe(0);
    // The team member's number and the talent's "Seen" are untouched.
    expect((await badges(w.member)).projects).toBe(1);
    const row = await prisma.application.findUniqueOrThrow({
      where: { id: a },
    });
    expect(row.producerSeenAt).toBeNull();

    // An applicant arriving afterwards counts for the owner again.
    await apply(w.roleB, w.talent2, { createdAt: new Date(Date.now() + 1000) });
    expect((await badges(w.owner)).projects).toBe(1);
    expect((await badges(w.member)).projects).toBe(2);
  });

  it("gives each team member their own tab clear", async () => {
    const w = await world();
    await apply(w.roleA, w.talent);
    await seen(w.member, { tab: "projects" });
    expect((await badges(w.member)).projects).toBe(0);
    expect((await badges(w.owner)).projects).toBe(1);
  });

  it("refuses another producer's roleId and an unknown one with 404", async () => {
    const w = await world();
    await seen(w.owner, { tab: "projects", roleId: w.strangerRole }, 404);
    await seen(w.owner, { tab: "projects", roleId: "no-such-role" }, 404);
    // And nothing of the stranger's was stamped.
    const stranger = await talent("Hana Test");
    const app = await apply(w.strangerRole, stranger);
    await seen(w.owner, { tab: "projects", roleId: w.strangerRole }, 404);
    const row = await prisma.application.findUniqueOrThrow({
      where: { id: app },
    });
    expect(row.producerSeenAt).toBeNull();
  });

  it("refuses the other side's tab and a malformed body", async () => {
    const w = await world();
    await seen(w.owner, { tab: "roles" }, 403);
    await seen(w.talent, { tab: "projects" }, 403);
    await seen(w.talent, {}, 400);
    await seen(w.talent, { tab: "profile" }, 400);
  });

  // --- Blocked and deleted parties -------------------------------------------

  it("does not count a blocked producer's invitations and offers", async () => {
    const w = await world();
    await invite(w, w.roleA, w.talent);
    await offer(w, w.roleB, w.talent);
    expect(await badges(w.talent)).toMatchObject({ roles: 1, today: 1 });

    expect(
      (
        await post(w.talent, "/v1/talents/me/block", {
          producerId: w.owner.profileId,
        })
      ).status,
    ).toBeLessThan(300);
    expect(await badges(w.talent)).toMatchObject({ roles: 0, today: 0 });
  });

  it("does not count an offer while its talent has the producer blocked", async () => {
    const w = await world();
    await offer(w, w.roleA, w.talent);
    // The offer itself left ISSUED (a block written before the cascade
    // existed, or one the cascade has not reached): closed to every action,
    // so it does not count.
    await prisma.talentProfile.update({
      where: { id: w.talent.profileId },
      data: { blockedProducers: [w.owner.profileId] },
    });
    expect((await badges(w.talent)).today).toBe(0);
  });

  it("does not show a team member a talent who blocked their own producer profile", async () => {
    const w = await world();
    const t3 = await talent("Nour Test");
    await apply(w.roleA, t3);
    await prisma.talentProfile.update({
      where: { id: t3.profileId },
      data: { blockedProducers: [w.member.profileId] },
    });
    expect((await badges(w.owner)).projects).toBe(1);
    expect((await badges(w.member)).projects).toBe(0);
  });

  it("drops what a deleted account leaves behind", async () => {
    const w = await world();
    // The owner's invitation and offer to the talent, and the talent's
    // application on the owner's project.
    await invite(w, w.roleA, w.talent);
    await offer(w, w.roleB, w.talent);
    const roleC = await role(w.projectId, "Extra");
    await apply(roleC, w.talent2);
    expect(await badges(w.talent)).toMatchObject({ roles: 1, today: 1 });
    expect((await badges(w.owner)).projects).toBe(1);

    // The applicant deletes their account: their application is withdrawn.
    await request(server())
      .delete("/v1/me")
      .set("Authorization", `Bearer ${w.talent2.token}`)
      .expect(204);
    expect((await badges(w.owner)).projects).toBe(0);

    // The producer deletes theirs: projects closed, offers cancelled.
    await request(server())
      .delete("/v1/me")
      .set("Authorization", `Bearer ${w.owner.token}`)
      .expect(204);
    expect(await badges(w.talent)).toMatchObject({ roles: 0, today: 0 });
  });
});
