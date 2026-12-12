// =============================================================================
// Admin Control Room metrics (2026-11-10), against a real Postgres + Redis.
// -----------------------------------------------------------------------------
// One small known dataset, seeded once; every endpoint is checked for the
// ADMIN-only gate, the shared zod contract and the plan §3 definitions,
// including Cairo-day bucketing around midnight.
// =============================================================================
import type { Prisma } from "@prisma/client";
import request from "supertest";

import {
  ActivityFeed,
  AdminQueues,
  EgyptGovernorates,
  MetricsFunnel,
  MetricsGeo,
  MetricsOverview,
  MetricsTeam,
  type AdminQueueKey,
  type KpiKey,
} from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { cairoDay } from "../../src/modules/admin/metrics/metrics-buckets";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

const HOUR = 3_600_000;
const ENDPOINTS = [
  "queues",
  "activity",
  "overview?range=7d",
  "funnel?range=30d",
  "geo",
  "team?range=30d",
] as const;

/** Cairo's UTC offset in hours at an instant (2 in winter, 3 in summer). */
function cairoOffsetHours(instant: Date): number {
  const hour = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Cairo",
    hour: "2-digit",
    hourCycle: "h23",
  }).format(instant);
  return (Number(hour) - instant.getUTCHours() + 24) % 24;
}

/** The UTC instant of a Cairo wall-clock time on a Cairo day. */
function cairoWallClock(day: string, time: string): Date {
  const naive = new Date(`${day}T${time}Z`);
  return new Date(naive.getTime() - cairoOffsetHours(naive) * HOUR);
}

function previousDay(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  return new Date(d.getTime() - 24 * HOUR).toISOString().slice(0, 10);
}

describe("integration — admin metrics", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let tokens: TokenService;
  let phoneSeq = 0;
  const now = new Date();
  const ago = (hours: number) => new Date(now.getTime() - hours * HOUR);

  const seed = {} as {
    adminToken: string;
    talentToken: string;
    adminA: string;
    adminB: string;
    talentUserId: string;
    pendingProjectId: string;
    legacyProjectId: string;
    approveAuditId: string;
    loginAuditId: string;
  };

  const http = () => request(ctx.app.getHttpServer());
  const nextPhone = () => `+2010966${String(++phoneSeq).padStart(5, "0")}`;
  const get = (path: string) =>
    http()
      .get(`/v1/admin/metrics/${path}`)
      .set("Authorization", `Bearer ${seed.adminToken}`);

  async function cleanDb(): Promise<void> {
    await ctx.app.get(RedisService).getClient().flushdb();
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
  }

  async function makeAdmin(email: string) {
    const user = await prisma.user.create({
      data: { phone: nextPhone(), email, role: "ADMIN", locale: "en" },
    });
    const pair = await tokens.issuePair({ userId: user.id, role: "ADMIN" });
    return { userId: user.id, token: pair.accessToken };
  }

  async function makeTalent(
    displayName: string,
    governorate: string,
    user: { deletedAt?: Date; suspendedAt?: Date } = {},
  ) {
    const row = await prisma.user.create({
      data: { phone: nextPhone(), role: "TALENT", locale: "ar", ...user },
    });
    const talent = await prisma.talentProfile.create({
      data: {
        userId: row.id,
        displayName,
        dob: new Date("1995-05-05T00:00:00.000Z"),
        gender: "FEMALE",
        city: governorate,
        governorate,
        categories: ["ACTOR"],
        languages: [],
        skills: [],
        dialects: [],
        ...(user.deletedAt ? { deletedAt: user.deletedAt } : {}),
      },
    });
    const pair = await tokens.issuePair({ userId: row.id, role: "TALENT" });
    return { userId: row.id, talentId: talent.id, token: pair.accessToken };
  }

  async function makeProducer(companyName: string, governorate: string) {
    const user = await prisma.user.create({
      data: { phone: nextPhone(), role: "PRODUCER", locale: "en" },
    });
    const producer = await prisma.producerProfile.create({
      data: {
        userId: user.id,
        companyName,
        companyType: "PRODUCTION_HOUSE",
        city: governorate,
        governorate,
        // Round 4 set 2: a first approval needs a verified producer.
        verified: true,
      },
    });
    return { userId: user.id, producerId: producer.id };
  }

  function role(title: string, closedAt?: Date) {
    return {
      title,
      category: "ACTOR" as const,
      payStatus: "PAID" as const,
      payAmountEgp: 5000,
      description: `${title} role`,
      ...(closedAt ? { closedAt } : {}),
    };
  }

  async function seedProjects(producerId: string) {
    const live = await prisma.project.create({
      data: {
        producerId,
        title: "Cairo Nights",
        type: "FILM",
        description: "A feature film.",
        city: "Cairo",
        governorate: "Cairo",
        status: "PUBLISHED",
        firstPublishedAt: ago(48),
        // Waited 12 h in review → team speed for projects.
        submittedAt: ago(60),
        moderatedAt: ago(48),
        roles: { create: [role("Lead"), role("Sister", ago(1))] },
      },
      include: { roles: { orderBy: { title: "asc" } } },
    });
    const pending = await prisma.project.create({
      data: {
        producerId,
        title: "Pending Show",
        type: "TV",
        description: "Waiting for review.",
        city: "Cairo",
        governorate: "Cairo",
        status: "PENDING_REVIEW",
        // Submitted 30 h ago against a 24 h SLA → overdue.
        submittedAt: ago(30),
        // Round 4 (G): approved below, and a first approval re-checks it.
        applyDeadline: new Date(now.getTime() + 14 * 24 * HOUR),
        roles: { create: [role("Host")] },
      },
    });
    // A later touch must not reset the wait: the queue counts from submittedAt.
    await prisma.project.update({
      where: { id: pending.id },
      data: { updatedAt: ago(2) },
    });
    // Stamped before submittedAt existed: falls back to updatedAt (13 h → at risk).
    const legacy = await prisma.project.create({
      data: {
        producerId,
        title: "Legacy Pending",
        type: "FILM",
        description: "Queued before the column.",
        city: "Cairo",
        governorate: "Cairo",
        status: "PENDING_REVIEW",
      },
    });
    await prisma.project.update({
      where: { id: legacy.id },
      data: { updatedAt: ago(13) },
    });
    // Decided in range but with no true submit time: no projects speed row.
    await prisma.project.create({
      data: {
        producerId,
        title: "Old Rejection",
        type: "FILM",
        description: "Decided before submittedAt.",
        city: "Cairo",
        governorate: "Cairo",
        status: "REJECTED",
        moderatedAt: ago(5),
      },
    });
    await prisma.project.create({
      data: {
        producerId,
        title: "Deleted Draft",
        type: "FILM",
        description: "Soft-deleted.",
        city: "Cairo",
        governorate: "Cairo",
        status: "PENDING_REVIEW",
        deletedAt: ago(1),
      },
    });
    const [lead, sister] = live.roles;
    return { live, pending, legacy, lead, sister };
  }

  async function seedQueues(talentUserId: string, reporterId: string) {
    await prisma.verification.create({
      data: {
        userId: talentUserId,
        kind: "NATIONAL_ID",
        status: "PENDING",
        createdAt: ago(30), // 30 h of 48 → at risk
      },
    });
    await prisma.verification.create({
      data: {
        userId: talentUserId,
        kind: "PORTFOLIO_URL",
        status: "APPROVED",
        createdAt: ago(10),
        reviewedAt: ago(4), // 6 h → within SLA
      },
    });
    const report = (data: {
      priority: "NORMAL" | "HIGH" | "URGENT";
      status: "OPEN" | "REVIEWING" | "RESOLVED";
      createdAt: Date;
      resolvedAt?: Date;
      subjectId: string;
    }) =>
      prisma.report.create({
        data: {
          reporterId,
          subjectType: "TALENT_PROFILE",
          reason: "HARASSMENT",
          ...data,
        },
      });
    await report({
      priority: "URGENT",
      status: "OPEN",
      createdAt: ago(5),
      subjectId: "s1",
    }); // overdue (4 h)
    await report({
      priority: "NORMAL",
      status: "OPEN",
      createdAt: ago(13),
      subjectId: "s2",
    }); // at risk
    await report({
      priority: "HIGH",
      status: "REVIEWING",
      createdAt: ago(1),
      subjectId: "s3",
    });
    await report({
      priority: "NORMAL",
      status: "RESOLVED",
      createdAt: ago(30),
      resolvedAt: ago(2), // 28 h → outside SLA
      subjectId: "s4",
    });
  }

  async function seedAudit(adminA: string, adminB: string, projectId: string) {
    const approve = await prisma.auditLog.create({
      data: {
        actorId: adminA,
        action: "admin.project_approve",
        subjectType: "project",
        subjectId: projectId,
        createdAt: ago(1),
      },
    });
    await prisma.auditLog.create({
      data: {
        actorId: adminA,
        action: "admin.verification_reject",
        subjectType: "verification",
        subjectId: "v-x",
        createdAt: ago(2),
      },
    });
    await prisma.auditLog.create({
      data: {
        actorId: adminB,
        action: "report.dismiss",
        subjectType: "report",
        subjectId: "r-x",
        createdAt: ago(3),
      },
    });
    // Outside every range, and noise that never counts.
    await prisma.auditLog.create({
      data: {
        actorId: adminA,
        action: "admin.project_approve",
        subjectType: "project",
        subjectId: projectId,
        createdAt: ago(24 * 400),
      },
    });
    const login = await prisma.auditLog.create({
      data: { actorId: adminA, action: "admin.login", createdAt: ago(0.5) },
    });
    return { approveId: approve.id, loginId: login.id };
  }

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    tokens = ctx.app.get(TokenService);
    await cleanDb();

    const adminA = await makeAdmin("ops-a@onset.test");
    const adminB = await makeAdmin("ops-b@onset.test");
    const mona = await makeTalent("Mona", "Cairo");
    const karim = await makeTalent("Karim", "Giza");
    await makeTalent("Gone", "Cairo", { deletedAt: ago(1) });
    await makeTalent("Benched", "Cairo", { suspendedAt: ago(1) });
    const nile = await makeProducer("Nile Studio", "Cairo");
    await makeProducer("Delta Films", "Alexandria");

    const { pending, legacy, lead, sister } = await seedProjects(
      nile.producerId,
    );
    const apply = (
      talentId: string,
      roleId: string,
      status: "SUBMITTED" | "SHORTLISTED" | "BOOKED",
    ) =>
      prisma.application.create({
        data: { talentId, roleId, status, selectedMediaIds: [] },
      });
    const monaLead = await apply(mona.talentId, lead.id, "SUBMITTED");
    await apply(karim.talentId, lead.id, "SHORTLISTED");
    const karimSister = await apply(karim.talentId, sister.id, "BOOKED");
    const monaSister = await apply(mona.talentId, sister.id, "BOOKED");

    const today = cairoDay(now);
    const booking = (
      app: { id: string; talentId: string },
      roleId: string,
      data: Partial<Prisma.BookingUncheckedCreateInput>,
    ) =>
      prisma.booking.create({
        data: {
          applicationId: app.id,
          roleId,
          talentId: app.talentId,
          producerId: nile.producerId,
          agreedPayStatus: "PAID",
          ...data,
        },
      });
    // 00:30 Cairo today is 22:30/21:30 UTC *yesterday*; 23:30 Cairo yesterday
    // shares that UTC day. UTC bucketing would put both on one day.
    const accepted = await booking(karimSister, sister.id, {
      status: "ACCEPTED",
      agreedPayAmountEgp: 5000,
      acceptedAt: cairoWallClock(today, "00:30:00"),
    });
    await booking(monaSister, sister.id, {
      status: "ACCEPTED",
      agreedPayAmountEgp: null,
      acceptedAt: cairoWallClock(previousDay(today), "23:30:00"),
    });
    await booking(monaLead, lead.id, {
      status: "DECLINED",
      declinedAt: ago(1),
    });
    await prisma.bookingAttention.create({
      data: {
        bookingId: accepted.id,
        reason: "ACCOUNT_DELETED",
        createdAt: ago(2),
      },
    });

    await seedQueues(mona.userId, karim.userId);
    const audit = await seedAudit(adminA.userId, adminB.userId, pending.id);

    Object.assign(seed, {
      adminToken: adminA.token,
      talentToken: mona.token,
      adminA: adminA.userId,
      adminB: adminB.userId,
      talentUserId: mona.userId,
      pendingProjectId: pending.id,
      legacyProjectId: legacy.id,
      approveAuditId: audit.approveId,
      loginAuditId: audit.loginId,
    });
  });

  afterAll(async () => {
    await cleanDb();
    await ctx.close();
  });

  it.each(ENDPOINTS)("GET %s is ADMIN-only (403 for talent)", async (path) => {
    const res = await http()
      .get(`/v1/admin/metrics/${path}`)
      .set("Authorization", `Bearer ${seed.talentToken}`);
    expect(res.status).toBe(403);
  });

  it("rejects an unknown range with 400", async () => {
    expect((await get("overview?range=5y")).status).toBe(400);
    expect((await get("activity?limit=0")).status).toBe(400);
  });

  it("queues: counts, overdue, at risk and urgent match the seed", async () => {
    const res = await get("queues");
    expect(res.status).toBe(200);
    const body = AdminQueues.parse(res.body);
    const q = (key: AdminQueueKey) => body.queues.find((x) => x.key === key)!;

    // Pending Show waits from submittedAt (30 h, overdue) despite a fresh
    // updatedAt; Legacy Pending has no submittedAt and falls back (13 h).
    expect(q("projects")).toMatchObject({
      open: 2,
      overdue: 1,
      atRisk: 1,
      slaHours: 24,
      oldestSince: ago(30).toISOString(),
    });
    expect(q("projects").oldest).toEqual([
      expect.objectContaining({
        id: seed.pendingProjectId,
        label: "Pending Show",
        detail: "Nile Studio",
        since: ago(30).toISOString(),
        overdue: true,
      }),
      expect.objectContaining({
        id: seed.legacyProjectId,
        since: ago(13).toISOString(),
        overdue: false,
      }),
    ]);
    expect(q("verifications")).toMatchObject({
      open: 1,
      overdue: 0,
      atRisk: 1,
      slaHours: 48,
    });
    expect(q("verifications").oldest[0]).toMatchObject({
      label: "Mona",
      detail: "National ID",
    });
    expect(q("reports")).toMatchObject({
      open: 3,
      overdue: 1,
      atRisk: 1,
      urgent: 1,
    });
    expect(q("reports").oldest[0]).toMatchObject({
      detail: "Urgent priority",
      overdue: true,
    });
    expect(q("reports").oldestSince).toBe(ago(13).toISOString());
    expect(q("bookingAttention")).toMatchObject({
      open: 1,
      overdue: 0,
      atRisk: 0,
    });
    expect(q("bookingAttention").oldest[0].label).toBe("Cairo Nights");
  });

  it("overview: KPIs, Cairo-day buckets and totals", async () => {
    const res = await get("overview?range=7d");
    expect(res.status).toBe(200);
    const body = MetricsOverview.parse(res.body);
    const kpi = (key: KpiKey) => body.kpis.find((k) => k.key === key)!;

    expect(body.bucket).toBe("day");
    expect(body.bucketStarts).toHaveLength(7);
    expect(body.bucketStarts[6]).toBe(cairoDay(now));
    expect(body.kpis.every((k) => k.series.length === 7)).toBe(true);

    // Deleted talent excluded; suspended still signed up; admins never count.
    expect(kpi("talentSignups").value).toBe(3);
    expect(kpi("producerSignups").value).toBe(2);
    expect(kpi("projectsPublished").value).toBe(1);
    expect(kpi("applications").value).toBe(4);
    expect(kpi("bookingsAccepted").value).toBe(2);
    expect(kpi("bookingsAccepted").series.slice(5)).toEqual([1, 1]);
    // PAID only, a null amount counts 0; 00:30 Cairo is today, not yesterday.
    expect(kpi("bookedEgp").value).toBe(5000);
    expect(kpi("bookedEgp").series.slice(5)).toEqual([0, 5000]);
    expect(body.kpis.every((k) => k.previous === 0)).toBe(true);

    expect(body.totals).toEqual({
      talent: 2,
      producers: 2,
      liveProjects: 1,
      openRoles: 1,
    });
  });

  it.each([
    ["30d", "day", 30],
    ["90d", "week", 13],
    ["12m", "month", 12],
  ])("overview %s has %s buckets × %i", async (range, bucket, count) => {
    const body = MetricsOverview.parse(
      (await get(`overview?range=${range}`)).body,
    );
    expect(body.bucket).toBe(bucket);
    expect(body.bucketStarts).toHaveLength(count);
    expect(body.kpis.every((k) => k.series.length === count)).toBe(true);
    expect(body.kpis.find((k) => k.key === "applications")!.value).toBe(4);
  });

  it("funnel: steps and health ratios", async () => {
    const res = await get("funnel?range=30d");
    expect(res.status).toBe(200);
    const body = MetricsFunnel.parse(res.body);
    expect(Object.fromEntries(body.steps.map((s) => [s.key, s.value]))).toEqual(
      {
        rolesOpened: 2, // the pending project was never published
        applications: 4,
        shortlisted: 3,
        bookingsIssued: 3,
        bookingsAccepted: 2,
        bookingsCompleted: 0,
      },
    );
    expect(body.health.applicationsPerRole).toBe(2);
    expect(body.health.offerAcceptRatePct).toBe(66.7);
    expect(body.health.fillRatePct).toBe(100);
    expect(body.health.medianHoursToFirstApplication).not.toBeNull();
    expect(body.health.medianHoursToFirstApplication!).toBeLessThan(1);
  });

  it("geo: all 27 governorates in order, live users only", async () => {
    const res = await get("geo");
    expect(res.status).toBe(200);
    const body = MetricsGeo.parse(res.body);
    expect(body.rows.map((r) => r.governorate)).toEqual([...EgyptGovernorates]);
    const row = (g: string) => body.rows.find((r) => r.governorate === g)!;
    expect(row("Cairo")).toEqual({
      governorate: "Cairo",
      talent: 1,
      producers: 1,
      liveProjects: 1,
    });
    expect(row("Giza").talent).toBe(1);
    expect(row("Alexandria").producers).toBe(1);
    expect(row("Aswan")).toEqual({
      governorate: "Aswan",
      talent: 0,
      producers: 0,
      liveProjects: 0,
    });
  });

  it("activity: merged newest first, decisions without noise, pageable", async () => {
    const res = await get("activity?limit=100");
    expect(res.status).toBe(200);
    const body = ActivityFeed.parse(res.body);
    const ids = body.items.map((i) => i.id);
    expect(ids).toContain(`talentJoined:${seed.talentUserId}`);
    expect(ids).toContain(`projectSubmitted:${seed.pendingProjectId}`);
    // Submitted items sit at submittedAt, not at their last touch.
    expect(
      body.items.find(
        (i) => i.id === `projectSubmitted:${seed.pendingProjectId}`,
      )?.at,
    ).toBe(ago(30).toISOString());
    expect(ids).toContain(`adminAction:${seed.approveAuditId}`);
    expect(ids).not.toContain(`adminAction:${seed.loginAuditId}`);
    expect(ids.some((id) => id.startsWith("bookingAccepted:"))).toBe(true);
    const ats = body.items.map((i) => i.at);
    expect([...ats].sort().reverse()).toEqual(ats);
    const approve = body.items.find(
      (i) => i.id === `adminAction:${seed.approveAuditId}`,
    )!;
    expect(approve).toMatchObject({
      actor: "ops-a@onset.test",
      action: "admin.project_approve",
      target: "Pending Show",
      subject: { type: "project", id: seed.pendingProjectId },
    });

    // `before` bounds projects by the same COALESCE(submittedAt, updatedAt)
    // that orders them: 20 h ago keeps the 30 h submit, drops the 13 h legacy.
    const older = ActivityFeed.parse(
      (
        await get(
          `activity?limit=100&before=${encodeURIComponent(ago(20).toISOString())}`,
        )
      ).body,
    );
    const olderIds = older.items.map((i) => i.id);
    expect(olderIds).toContain(`projectSubmitted:${seed.pendingProjectId}`);
    expect(olderIds).not.toContain(`projectSubmitted:${seed.legacyProjectId}`);
    expect(ids).toContain(`projectSubmitted:${seed.legacyProjectId}`);

    const first = ActivityFeed.parse((await get("activity?limit=2")).body);
    expect(first.items).toHaveLength(2);
    expect(first.nextBefore).toBe(first.items[1].at);
    const next = ActivityFeed.parse(
      (
        await get(
          `activity?limit=2&before=${encodeURIComponent(first.nextBefore!)}`,
        )
      ).body,
    );
    expect(next.items.every((i) => i.at < first.nextBefore!)).toBe(true);
  });

  it("team: operators, speed vs SLA and a Saturday-first heatmap", async () => {
    const res = await get("team?range=30d");
    expect(res.status).toBe(200);
    const body = MetricsTeam.parse(res.body);

    expect(body.operators).toEqual([
      expect.objectContaining({
        userId: seed.adminA,
        decisions: 2,
        approvals: 1,
        rejections: 1,
      }),
      expect.objectContaining({
        userId: seed.adminB,
        decisions: 1,
        approvals: 0,
        rejections: 0,
      }),
    ]);
    expect(body.operators[0].lastActiveAt).toBe(ago(1).toISOString());

    const speed = Object.fromEntries(body.speed.map((s) => [s.queue, s]));
    expect(speed.verifications).toMatchObject({
      decided: 1,
      medianHours: 6,
      p90Hours: 6,
      withinSlaPct: 100,
    });
    expect(speed.reports).toMatchObject({
      decided: 1,
      medianHours: 28,
      withinSlaPct: 0,
    });
    expect(speed.bookingAttention).toEqual({
      queue: "bookingAttention",
      decided: 0,
      medianHours: null,
      p90Hours: null,
      withinSlaPct: null,
    });
    // Only Cairo Nights has a true submit time (12 h); Old Rejection is out.
    expect(speed.projects).toMatchObject({
      decided: 1,
      medianHours: 12,
      p90Hours: 12,
      withinSlaPct: 100,
    });
    expect(body.speed.map((s) => s.queue)).toEqual([
      "projects",
      "verifications",
      "reports",
      "bookingAttention",
    ]);

    expect(body.heatmap.flat().reduce((a, b) => a + b, 0)).toBe(3);
    const approvedAt = ago(1);
    const local = new Date(
      approvedAt.getTime() + cairoOffsetHours(approvedAt) * HOUR,
    );
    const row = (local.getUTCDay() + 1) % 7; // Saturday = 0
    expect(body.heatmap[row][local.getUTCHours()]).toBeGreaterThanOrEqual(1);
  });

  // Last on purpose: it approves the seeded pending project.
  it("an admin decision clears the cache: the queue count drops at once", async () => {
    const projectsQueue = async () =>
      AdminQueues.parse((await get("queues")).body).queues.find(
        (q) => q.key === "projects",
      )!;
    const before = await projectsQueue(); // warms the 10 s cache
    expect(before.open).toBe(2);

    await http()
      .post(`/v1/admin/projects/${seed.pendingProjectId}/approve`)
      .set("Authorization", `Bearer ${seed.adminToken}`)
      .expect(200);

    const after = await projectsQueue();
    expect(after.open).toBe(1);
    expect(after.oldest.map((p) => p.id)).not.toContain(seed.pendingProjectId);
  });
});
