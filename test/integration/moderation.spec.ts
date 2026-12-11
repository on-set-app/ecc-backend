// =============================================================================
// QA 2026-11-02 — moderation slice, against a real Postgres + Redis.
// -----------------------------------------------------------------------------
// Races are fired with Promise.all through HTTP and must produce exactly one
// winner (the rest 409), and side effects (notifications, audit rows) only
// for the winner. Also covers: outcome notifications, RESOLVE_WARN, the
// reversible hide, restore visibility, oldest-first queues, the re-review
// diff, wildcard-safe search, the audit viewer and the admin-id leak.
// =============================================================================
import request from "supertest";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

const PARALLEL = 5;

describe("integration — moderation", () => {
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
    await prisma.notification.deleteMany();
    await prisma.bookingAttention.deleteMany();
    await prisma.booking.deleteMany();
    await prisma.application.deleteMany();
    await prisma.auditLog.deleteMany();
    await prisma.report.deleteMany();
    await prisma.verification.deleteMany();
    await prisma.role.deleteMany();
    await prisma.project.deleteMany();
    await prisma.mediaAsset.deleteMany();
    await prisma.producerProfile.deleteMany();
    await prisma.talentProfile.deleteMany();
    await prisma.refreshToken.deleteMany();
    await prisma.user.deleteMany();
  });

  const http = () => request(ctx.app.getHttpServer());
  const nextPhone = () => `+2010977${String(++phoneSeq).padStart(5, "0")}`;

  async function makeAdmin(email = "admin@onset.test") {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        email,
        role: "ADMIN",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    const pair = await tokens.issuePair({ userId: user.id, role: "ADMIN" });
    return { userId: user.id, token: pair.accessToken };
  }

  async function makeProducer(companyName = "Nile Studio") {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        role: "PRODUCER",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    const producer = await prisma.producerProfile.create({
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
    return {
      userId: user.id,
      producerId: producer.id,
      token: pair.accessToken,
    };
  }

  async function makeTalent(displayName = "Talent One") {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        role: "TALENT",
        roleConfirmedAt: new Date(),
        locale: "ar",
        fullName: `${displayName} Legal`,
      },
    });
    const talent = await prisma.talentProfile.create({
      data: {
        userId: user.id,
        displayName,
        dob: new Date("1995-05-05T00:00:00.000Z"),
        gender: "FEMALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR"],
        languages: [],
        skills: [],
        dialects: [],
      },
    });
    const pair = await tokens.issuePair({ userId: user.id, role: "TALENT" });
    return { userId: user.id, talentId: talent.id, token: pair.accessToken };
  }

  async function makePendingProject(
    producerId: string,
    overrides: { title?: string; createdAt?: Date } = {},
  ) {
    return prisma.project.create({
      data: {
        producerId,
        title: overrides.title ?? "Cairo Nights",
        type: "FILM",
        description: "A feature film shooting in Cairo next spring.",
        city: "Cairo",
        governorate: "Cairo",
        status: "PENDING_REVIEW",
        rolesFrozen: true,
        // Round 4 (G): a first approval re-checks the deadline.
        applyDeadline: new Date(Date.now() + 14 * 86_400_000),
        ...(overrides.createdAt ? { createdAt: overrides.createdAt } : {}),
        roles: {
          create: {
            title: "Lead",
            category: "ACTOR",
            headcount: 1,
            gender: "FEMALE",
            ageMin: 20,
            ageMax: 30,
            payStatus: "PAID",
            payAmountEgp: 5000,
            description: "The lead role.",
          },
        },
      },
    });
  }

  function statuses(responses: request.Response[]): number[] {
    return responses.map((r) => r.status).sort();
  }

  // ===========================================================================
  // 1. Project approve / reject — one winner
  // ===========================================================================

  it("parallel approvals publish once; losers get 409; one notification", async () => {
    const admin = await makeAdmin();
    const producer = await makeProducer();
    const project = await makePendingProject(producer.producerId);

    const responses = await Promise.all(
      Array.from({ length: PARALLEL }, () =>
        http()
          .post(`/v1/admin/projects/${project.id}/approve`)
          .set("Authorization", `Bearer ${admin.token}`),
      ),
    );

    expect(statuses(responses)).toEqual([200, 409, 409, 409, 409]);
    const notes = await prisma.notification.findMany({
      where: { userId: producer.userId },
    });
    expect(notes.map((n) => n.type)).toEqual(["PROJECT_APPROVED"]);
    expect(
      await prisma.auditLog.count({
        where: { action: "admin.project_approve" },
      }),
    ).toBe(1);
    const after = await prisma.project.findUniqueOrThrow({
      where: { id: project.id },
    });
    expect(after.status).toBe("PUBLISHED");
    expect(after.approvedSnapshot).not.toBeNull();
  });

  it("approve and reject sent together: exactly one decision lands", async () => {
    const admin = await makeAdmin();
    const producer = await makeProducer();
    const project = await makePendingProject(producer.producerId);

    const responses = await Promise.all([
      http()
        .post(`/v1/admin/projects/${project.id}/approve`)
        .set("Authorization", `Bearer ${admin.token}`),
      http()
        .post(`/v1/admin/projects/${project.id}/reject`)
        .set("Authorization", `Bearer ${admin.token}`)
        .send({ reason: "Pay is missing" }),
      http()
        .post(`/v1/admin/projects/${project.id}/reject`)
        .set("Authorization", `Bearer ${admin.token}`)
        .send({ reason: "Pay is missing" }),
    ]);

    expect(statuses(responses)).toEqual([200, 409, 409]);
    expect(
      await prisma.notification.count({ where: { userId: producer.userId } }),
    ).toBe(1);
  });

  it("reject notifies the producer with the reason; a blank reason is 400", async () => {
    const admin = await makeAdmin();
    const producer = await makeProducer();
    const project = await makePendingProject(producer.producerId);

    await http()
      .post(`/v1/admin/projects/${project.id}/reject`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({ reason: "    " })
      .expect(400);

    await http()
      .post(`/v1/admin/projects/${project.id}/reject`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({ reason: "Add the shoot dates" })
      .expect(200);

    const [note] = await prisma.notification.findMany({
      where: { userId: producer.userId },
    });
    expect(note.type).toBe("PROJECT_REJECTED");
    expect(note.body).toContain("Add the shoot dates");
    expect(note.actionRoute).toBe(`/projects/${project.id}`);
  });

  // ===========================================================================
  // 2. Queues — oldest first, re-review diff, hidden filter
  // ===========================================================================

  it("the project queue is oldest-first and flags an edited re-review with a diff", async () => {
    const admin = await makeAdmin();
    const producer = await makeProducer();
    const older = await makePendingProject(producer.producerId, {
      title: "Older",
      createdAt: new Date("2026-10-01T00:00:00Z"),
    });
    const newer = await makePendingProject(producer.producerId, {
      title: "Newer",
      createdAt: new Date("2026-10-20T00:00:00Z"),
    });

    const queue = await http()
      .get("/v1/admin/projects?status=PENDING_REVIEW")
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    expect(queue.body.map((p: { id: string }) => p.id)).toEqual([
      older.id,
      newer.id,
    ]);

    // Approve, then simulate the producer's live edit sending it back.
    await http()
      .post(`/v1/admin/projects/${older.id}/approve`)
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    await prisma.project.update({
      where: { id: older.id },
      data: { status: "PENDING_REVIEW", title: "Older (edited)" },
    });
    await prisma.role.updateMany({
      where: { projectId: older.id },
      data: { payAmountEgp: 9000 },
    });

    const list = await http()
      .get("/v1/admin/projects?status=PENDING_REVIEW")
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    const row = list.body.find((p: { id: string }) => p.id === older.id);
    expect(row.edited).toBe(true);
    expect(
      list.body.find((p: { id: string }) => p.id === newer.id).edited,
    ).toBe(false);

    const review = await http()
      .get(`/v1/admin/projects/${older.id}`)
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    expect(review.body.review.edited).toBe(true);
    expect(review.body.review.changes).toEqual(
      expect.arrayContaining([
        { field: "title", before: "Older", after: "Older (edited)" },
        { field: "roles[Lead].payAmountEgp", before: "5000", after: "9000" },
      ]),
    );
  });

  it("the verification queue is oldest-first", async () => {
    const admin = await makeAdmin();
    const a = await makeProducer("A");
    const b = await makeProducer("B");
    const first = await prisma.verification.create({
      data: {
        userId: a.userId,
        kind: "PORTFOLIO_URL",
        documentUrl: "https://a.example/portfolio",
        createdAt: new Date("2026-10-01T00:00:00Z"),
      },
    });
    const second = await prisma.verification.create({
      data: {
        userId: b.userId,
        kind: "PORTFOLIO_URL",
        documentUrl: "https://b.example/portfolio",
        createdAt: new Date("2026-10-05T00:00:00Z"),
      },
    });
    const res = await http()
      .get("/v1/admin/verifications?status=PENDING")
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    expect(res.body.map((v: { id: string }) => v.id)).toEqual([
      first.id,
      second.id,
    ]);
    expect(res.body[0].profile).toEqual(
      expect.objectContaining({ kind: "PRODUCER", displayName: "A" }),
    );
  });

  // ===========================================================================
  // 3. Verifications — one winner, enriched admin view, no admin-id leak
  // ===========================================================================

  it("parallel verification approvals decide once and notify once", async () => {
    const admin = await makeAdmin();
    const talent = await makeTalent();
    const v = await prisma.verification.create({
      data: {
        userId: talent.userId,
        kind: "NATIONAL_ID",
        documentKey: `private/identity/${talent.userId}/front.jpg`,
      },
    });

    const responses = await Promise.all([
      ...Array.from({ length: PARALLEL - 1 }, () =>
        http()
          .post(`/v1/admin/verifications/${v.id}/approve`)
          .set("Authorization", `Bearer ${admin.token}`)
          .send({}),
      ),
      http()
        .post(`/v1/admin/verifications/${v.id}/reject`)
        .set("Authorization", `Bearer ${admin.token}`)
        .send({ reason: "Blurry photo" }),
    ]);

    expect(statuses(responses)).toEqual([200, 409, 409, 409, 409]);
    expect(
      await prisma.auditLog.count({
        where: { action: { startsWith: "admin.verification_" } },
      }),
    ).toBe(1);

    const list = await http()
      .get("/v1/admin/verifications")
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    expect(list.body[0].reviewer).toEqual(
      expect.objectContaining({
        userId: admin.userId,
        email: "admin@onset.test",
      }),
    );
    expect(list.body[0].profile).toEqual(
      expect.objectContaining({
        kind: "TALENT",
        id: talent.talentId,
        displayName: "Talent One",
        dob: "1995-05-05",
      }),
    );

    // The owner sees the decision, never the admin's id.
    const mine = await http()
      .get("/v1/verifications/me")
      .set("Authorization", `Bearer ${talent.token}`)
      .expect(200);
    expect(mine.body[0].reviewedBy).toBeNull();
    expect(mine.body[0].reviewedAt).not.toBeNull();
  });

  it("parallel verification submits create exactly one PENDING row", async () => {
    const producer = await makeProducer();
    const responses = await Promise.all(
      Array.from({ length: PARALLEL }, () =>
        http()
          .post("/v1/verifications")
          .set("Authorization", `Bearer ${producer.token}`)
          .send({
            kind: "PORTFOLIO_URL",
            documentUrl: "https://nile.example/work",
          }),
      ),
    );
    expect(statuses(responses)).toEqual([201, 409, 409, 409, 409]);
    expect(
      await prisma.verification.count({ where: { userId: producer.userId } }),
    ).toBe(1);
  });

  // ===========================================================================
  // 4. Reports — submit/resolve races, warn, hide/unhide, drawer data
  // ===========================================================================

  async function fileReport(
    reporterToken: string,
    subject: {
      subjectType: string;
      subjectId: string;
    },
  ) {
    const res = await http()
      .post("/v1/reports")
      .set("Authorization", `Bearer ${reporterToken}`)
      .send({ ...subject, reason: "HARASSMENT", notes: "Rude messages" })
      .expect(201);
    return res.body as { id: string };
  }

  it("parallel report submits collapse into one report", async () => {
    const reporter = await makeTalent("Reporter");
    const producer = await makeProducer();
    const responses = await Promise.all(
      Array.from({ length: PARALLEL }, () =>
        http()
          .post("/v1/reports")
          .set("Authorization", `Bearer ${reporter.token}`)
          .send({
            subjectType: "PRODUCER_PROFILE",
            subjectId: producer.producerId,
            reason: "SPAM",
          }),
      ),
    );
    expect(responses.every((r) => r.status === 201)).toBe(true);
    expect(new Set(responses.map((r) => r.body.id)).size).toBe(1);
    expect(await prisma.report.count()).toBe(1);
  });

  it("parallel resolves decide once; RESOLVE_WARN warns the subject and tells the reporter", async () => {
    const admin = await makeAdmin();
    const reporter = await makeTalent("Reporter");
    const producer = await makeProducer();
    const report = await fileReport(reporter.token, {
      subjectType: "PRODUCER_PROFILE",
      subjectId: producer.producerId,
    });

    const responses = await Promise.all(
      Array.from({ length: PARALLEL }, () =>
        http()
          .post(`/v1/admin/reports/${report.id}/resolve`)
          .set("Authorization", `Bearer ${admin.token}`)
          .send({ action: "RESOLVE_WARN", reason: "Keep it professional" }),
      ),
    );
    expect(statuses(responses)).toEqual([200, 409, 409, 409, 409]);

    const subjectNotes = await prisma.notification.findMany({
      where: { userId: producer.userId },
    });
    expect(subjectNotes.map((n) => n.type)).toEqual(["MODERATION_WARNING"]);
    expect(subjectNotes[0].body).toContain("Keep it professional");
    const reporterNotes = await prisma.notification.findMany({
      where: { userId: reporter.userId },
    });
    expect(reporterNotes.map((n) => n.type)).toEqual(["REPORT_RESOLVED"]);
  });

  it("hiding a project is reversible, notifies the owner and is filterable", async () => {
    const admin = await makeAdmin();
    const reporter = await makeTalent("Reporter");
    const producer = await makeProducer();
    const project = await makePendingProject(producer.producerId);
    await prisma.project.update({
      where: { id: project.id },
      data: { status: "PUBLISHED" },
    });
    const report = await fileReport(reporter.token, {
      subjectType: "PROJECT",
      subjectId: project.id,
    });

    // The drawer has the reporter, a preview and the right subject link.
    const queue = await http()
      .get("/v1/admin/reports")
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    expect(queue.body.items[0]).toEqual(
      expect.objectContaining({
        reporter: expect.objectContaining({
          userId: reporter.userId,
          displayName: "Reporter",
        }),
        subject: expect.objectContaining({
          exists: true,
          title: "Cairo Nights",
          ownerUserId: producer.userId,
          projectId: project.id,
          hiddenAt: null,
        }),
      }),
    );

    await http()
      .post(`/v1/admin/reports/${report.id}/resolve`)
      .set("Authorization", `Bearer ${admin.token}`)
      .send({ action: "RESOLVE_HIDE_SUBJECT", reason: "Asks for a fee" })
      .expect(200);

    const hidden = await prisma.project.findUniqueOrThrow({
      where: { id: project.id },
    });
    expect(hidden.deletedAt).toBeNull();
    expect(hidden.hiddenAt).not.toBeNull();
    expect(hidden.hiddenBy).toBe(admin.userId);
    expect(hidden.hiddenReason).toBe("Asks for a fee");

    const owner = await prisma.notification.findMany({
      where: { userId: producer.userId },
    });
    expect(owner.map((n) => n.type)).toEqual(["CONTENT_HIDDEN"]);

    const filtered = await http()
      .get("/v1/admin/projects?hidden=true")
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    expect(filtered.body.map((p: { id: string }) => p.id)).toEqual([
      project.id,
    ]);
    expect(filtered.body[0].hiddenAt).not.toBeNull();
    const visible = await http()
      .get("/v1/admin/projects?hidden=false")
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    expect(visible.body).toHaveLength(0);

    await http()
      .post("/v1/admin/moderation/unhide")
      .set("Authorization", `Bearer ${admin.token}`)
      .send({ subjectType: "PROJECT", subjectId: project.id })
      .expect(200);
    const back = await prisma.project.findUniqueOrThrow({
      where: { id: project.id },
    });
    expect(back.hiddenAt).toBeNull();
    expect(
      (
        await prisma.notification.findMany({
          where: { userId: producer.userId },
          orderBy: { createdAt: "asc" },
        })
      ).map((n) => n.type),
    ).toEqual(["CONTENT_HIDDEN", "CONTENT_RESTORED"]);

    const again = await http()
      .post("/v1/admin/moderation/unhide")
      .set("Authorization", `Bearer ${admin.token}`)
      .send({ subjectType: "PROJECT", subjectId: project.id })
      .expect(409);
    expect(again.body.code).toBe("CONTENT_NOT_HIDDEN");
  });

  it("a direct hide of a talent profile keeps it alive and shows on the admin page", async () => {
    const admin = await makeAdmin();
    const talent = await makeTalent();
    await http()
      .post("/v1/admin/moderation/hide")
      .set("Authorization", `Bearer ${admin.token}`)
      .send({
        subjectType: "TALENT_PROFILE",
        subjectId: talent.talentId,
        reason: "Impersonation",
      })
      .expect(200);
    const row = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: talent.talentId },
    });
    expect(row.deletedAt).toBeNull();
    expect(row.hiddenAt).not.toBeNull();

    const second = await http()
      .post("/v1/admin/moderation/hide")
      .set("Authorization", `Bearer ${admin.token}`)
      .send({
        subjectType: "TALENT_PROFILE",
        subjectId: talent.talentId,
        reason: "Impersonation",
      })
      .expect(409);
    expect(second.body.code).toBe("CONTENT_ALREADY_HIDDEN");

    const detail = await http()
      .get(`/v1/admin/users/${talent.userId}`)
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    expect(detail.body.talentProfile.hiddenReason).toBe("Impersonation");

    const hiddenUsers = await http()
      .get("/v1/admin/users?hidden=true")
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    expect(hiddenUsers.body.items.map((u: { id: string }) => u.id)).toEqual([
      talent.userId,
    ]);
  });

  // ===========================================================================
  // 5. Users — restore visibility, wildcard-safe search
  // ===========================================================================

  it("restore brings the talent profile back to PUBLIC", async () => {
    const admin = await makeAdmin();
    const talent = await makeTalent();
    const lockedAt = new Date();
    await prisma.user.update({
      where: { id: talent.userId },
      data: { deletedAt: lockedAt },
    });
    await prisma.talentProfile.update({
      where: { id: talent.talentId },
      data: { deletedAt: lockedAt, visibility: "HIDDEN" },
    });

    await http()
      .post(`/v1/admin/users/${talent.userId}/restore`)
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);

    const row = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: talent.talentId },
    });
    expect(row.deletedAt).toBeNull();
    expect(row.visibility).toBe("PUBLIC");
  });

  it("search treats % and _ literally", async () => {
    const admin = await makeAdmin();
    await makeTalent("Plain Name");
    await makeTalent("Odd_Name");

    const pct = await http()
      .get(`/v1/admin/users?q=${encodeURIComponent("%%%")}`)
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    expect(pct.body.total).toBe(0);

    const underscore = await http()
      .get(`/v1/admin/users?q=${encodeURIComponent("d_N")}`)
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    expect(
      underscore.body.items.map((u: { displayName: string }) => u.displayName),
    ).toEqual(["Odd_Name"]);
  });

  // ===========================================================================
  // 6. Audit trail viewer
  // ===========================================================================

  it("lists audit rows newest-first, filtered and paginated", async () => {
    const admin = await makeAdmin();
    const other = await makeAdmin("second@onset.test");
    const producer = await makeProducer();
    const p1 = await makePendingProject(producer.producerId, { title: "P1" });
    const p2 = await makePendingProject(producer.producerId, { title: "P2" });
    await http()
      .post(`/v1/admin/projects/${p1.id}/approve`)
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    await http()
      .post(`/v1/admin/projects/${p2.id}/reject`)
      .set("Authorization", `Bearer ${other.token}`)
      .send({ reason: "Missing dates" })
      .expect(200);

    const all = await http()
      .get("/v1/admin/audit?pageSize=1")
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    expect(all.body.total).toBeGreaterThanOrEqual(2);
    expect(all.body.items).toHaveLength(1);

    const byActor = await http()
      .get(`/v1/admin/audit?actorId=${other.userId}`)
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    expect(byActor.body.items.map((r: { action: string }) => r.action)).toEqual(
      ["admin.project_reject"],
    );
    expect(byActor.body.items[0].actor).toEqual(
      expect.objectContaining({ email: "second@onset.test" }),
    );

    const bySubject = await http()
      .get(`/v1/admin/audit?subjectType=project&subjectId=${p1.id}`)
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    expect(
      bySubject.body.items.map((r: { action: string }) => r.action),
    ).toEqual(["admin.project_approve"]);

    const byAction = await http()
      .get("/v1/admin/audit?action=admin.project_reject")
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    expect(byAction.body.total).toBe(1);

    await http()
      .get("/v1/admin/audit")
      .set("Authorization", `Bearer ${producer.token}`)
      .expect(403);
  });

  // ===========================================================================
  // 7. Bookings needing attention (lifecycle writes rows; admin resolves)
  // ===========================================================================

  it("lists open booking-attention rows and resolves each once", async () => {
    const admin = await makeAdmin();
    const producer = await makeProducer();
    const talent = await makeTalent("Gone Talent");
    const project = await makePendingProject(producer.producerId);
    const [role] = await prisma.role.findMany({
      where: { projectId: project.id },
    });
    const application = await prisma.application.create({
      data: { roleId: role.id, talentId: talent.talentId, status: "BOOKED" },
    });
    const booking = await prisma.booking.create({
      data: {
        applicationId: application.id,
        roleId: role.id,
        talentId: talent.talentId,
        producerId: producer.producerId,
        status: "ACCEPTED",
        agreedPayStatus: "PAID",
        agreedPayAmountEgp: 5000,
      },
    });
    await prisma.user.update({
      where: { id: talent.userId },
      data: { deletedAt: new Date() },
    });
    const row = await prisma.bookingAttention.create({
      data: { bookingId: booking.id, reason: "ACCOUNT_DELETED" },
    });

    const open = await http()
      .get("/v1/admin/booking-attention")
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    expect(open.body.total).toBe(1);
    expect(open.body.items[0].booking).toEqual(
      expect.objectContaining({
        id: booking.id,
        projectTitle: "Cairo Nights",
        roleTitle: "Lead",
      }),
    );
    expect(open.body.items[0].booking.talent.deletedAt).not.toBeNull();

    const responses = await Promise.all(
      Array.from({ length: PARALLEL }, () =>
        http()
          .post(`/v1/admin/booking-attention/${row.id}/resolve`)
          .set("Authorization", `Bearer ${admin.token}`)
          .send({ note: "Called the producer" }),
      ),
    );
    expect(statuses(responses)).toEqual([200, 409, 409, 409, 409]);
    expect(
      await prisma.auditLog.count({
        where: { action: "admin.booking_attention_resolve" },
      }),
    ).toBe(1);

    const resolved = await http()
      .get("/v1/admin/booking-attention?state=resolved")
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    expect(resolved.body.items[0].resolvedBy).toEqual(
      expect.objectContaining({
        userId: admin.userId,
        email: "admin@onset.test",
      }),
    );
    const stillOpen = await http()
      .get("/v1/admin/booking-attention")
      .set("Authorization", `Bearer ${admin.token}`)
      .expect(200);
    expect(stillOpen.body.total).toBe(0);
  });
});
