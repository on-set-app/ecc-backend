// =============================================================================
// Admin metrics query budget (review 2026-11-10). The Command Center polls
// queues + activity every 30 s per open tab; this pins how many SQL
// statements one poll costs, counted from Prisma `query` events on a real
// Postgres, and that the TTL cache absorbs repeat polls.
// =============================================================================
import { PrismaClient } from "@prisma/client";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { AdminMetricsActivityService } from "../../src/modules/admin/metrics/admin-metrics-activity.service";
import { AdminMetricsQueuesService } from "../../src/modules/admin/metrics/admin-metrics-queues.service";
import { AdminMetricsController } from "../../src/modules/admin/metrics/admin-metrics.controller";
import { createTestApp, type TestApp } from "../helpers/test-app";

const HOUR = 3_600_000;

describe("integration — admin metrics query budget", () => {
  let ctx: TestApp;
  let client: PrismaClient<{ log: [{ emit: "event"; level: "query" }] }>;
  let statements = 0;
  let releaseBarrier: (() => void) | undefined;
  const ago = (hours: number) => new Date(Date.now() - hours * HOUR);

  async function clean(): Promise<void> {
    await client.bookingAttention.deleteMany();
    await client.booking.deleteMany();
    await client.application.deleteMany();
    await client.auditLog.deleteMany();
    await client.report.deleteMany();
    await client.verification.deleteMany();
    await client.role.deleteMany();
    await client.project.deleteMany();
    await client.producerProfile.deleteMany();
    await client.talentProfile.deleteMany();
    await client.refreshToken.deleteMany();
    await client.user.deleteMany();
  }

  /** At least one row behind every source, so relation reads happen too. */
  async function seed(): Promise<void> {
    const admin = await client.user.create({
      data: {
        phone: "+201095500001",
        email: "budget@onset.test",
        role: "ADMIN",
      },
    });
    const talentUser = await client.user.create({
      data: { phone: "+201095500002", role: "TALENT" },
    });
    const talent = await client.talentProfile.create({
      data: {
        userId: talentUser.id,
        displayName: "Mona",
        dob: new Date("1995-05-05T00:00:00Z"),
        gender: "FEMALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR"],
        languages: [],
        skills: [],
        dialects: [],
      },
    });
    const producerUser = await client.user.create({
      data: { phone: "+201095500003", role: "PRODUCER" },
    });
    const producer = await client.producerProfile.create({
      data: {
        userId: producerUser.id,
        companyName: "Nile Studio",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
      },
    });
    const role = {
      title: "Lead",
      category: "ACTOR" as const,
      payStatus: "PAID" as const,
      payAmountEgp: 5000,
      description: "Lead role",
    };
    const live = await client.project.create({
      data: {
        producerId: producer.id,
        title: "Cairo Nights",
        type: "FILM",
        description: "Live.",
        city: "Cairo",
        governorate: "Cairo",
        status: "PUBLISHED",
        firstPublishedAt: ago(48),
        roles: { create: [role] },
      },
      include: { roles: true },
    });
    await client.project.create({
      data: {
        producerId: producer.id,
        title: "Pending Show",
        type: "TV",
        description: "Pending.",
        city: "Cairo",
        governorate: "Cairo",
        status: "PENDING_REVIEW",
        submittedAt: ago(30),
      },
    });
    const application = await client.application.create({
      data: {
        talentId: talent.id,
        roleId: live.roles[0].id,
        selectedMediaIds: [],
      },
    });
    const booking = await client.booking.create({
      data: {
        applicationId: application.id,
        roleId: live.roles[0].id,
        talentId: talent.id,
        producerId: producer.id,
        agreedPayStatus: "PAID",
        status: "ACCEPTED",
        acceptedAt: ago(3),
      },
    });
    await client.bookingAttention.create({
      data: { bookingId: booking.id, reason: "ACCOUNT_DELETED" },
    });
    await client.verification.create({
      data: { userId: talentUser.id, kind: "NATIONAL_ID", status: "PENDING" },
    });
    await client.report.create({
      data: {
        reporterId: talentUser.id,
        subjectType: "PROJECT",
        subjectId: live.id,
        reason: "SPAM",
        priority: "URGENT",
      },
    });
    await client.auditLog.create({
      data: {
        actorId: admin.id,
        action: "admin.project_approve",
        subjectType: "project",
        subjectId: live.id,
      },
    });
    await client.auditLog.create({
      data: {
        actorId: admin.id,
        action: "admin.user_suspend",
        subjectType: "user",
        subjectId: talentUser.id,
      },
    });
  }

  async function flushQueryEvents(): Promise<void> {
    const delivered = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
    // The query engine's log stream is ordered; wait for this marker's event,
    // not just its result promise, before reading/resetting the counter.
    await client.$queryRaw`SELECT 1 /* metrics-query-barrier */`;
    await delivered;
    releaseBarrier = undefined;
  }

  async function countStatements(fn: () => Promise<unknown>): Promise<number> {
    await flushQueryEvents();
    statements = 0;
    await fn();
    await flushQueryEvents();
    return statements;
  }

  beforeAll(async () => {
    client = new PrismaClient({
      datasources: { db: { url: process.env.DATABASE_URL! } },
      log: [{ emit: "event", level: "query" }],
    });
    client.$on("query", (event) => {
      if (event.query.includes("metrics-query-barrier")) releaseBarrier?.();
      else statements += 1;
    });
    ctx = await createTestApp((b) =>
      b.overrideProvider(PrismaService).useValue(client),
    );
    await clean();
    await seed();
  });

  afterAll(async () => {
    await clean();
    await ctx.close();
    await client.$disconnect();
  });

  // Before the review fix (measured the same way): queues 26, activity 26.
  // UX phase B8: +1, the open support request count.
  it("a queues computation is 9 statements: one count + one preview per queue, and the open support count", async () => {
    const queues = ctx.app.get(AdminMetricsQueuesService);
    expect(await countStatements(() => queues.queues())).toBe(9);
  });

  it("an activity computation stays within its budget", async () => {
    const activity = ctx.app.get(AdminMetricsActivityService);
    // 8 sources; Prisma reads each selected relation with its own statement.
    expect(
      await countStatements(() => activity.feed({ limit: 30 })),
    ).toBeLessThanOrEqual(25);
  });

  it("serves repeat polls from the cache; older activity pages bypass it", async () => {
    const controller = ctx.app.get(AdminMetricsController);
    expect(await countStatements(() => controller.queues())).toBe(9);
    expect(await countStatements(() => controller.queues())).toBe(0);

    const firstPage = () => controller.activity({ limit: 30 });
    expect(await countStatements(firstPage)).toBeGreaterThan(0);
    expect(await countStatements(firstPage)).toBe(0);

    const olderPage = () =>
      controller.activity({ limit: 30, before: new Date().toISOString() });
    expect(await countStatements(olderPage)).toBeGreaterThan(0);
    expect(await countStatements(olderPage)).toBeGreaterThan(0);
  });
});
