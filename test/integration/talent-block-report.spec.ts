import request from "supertest";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TalentBlockFixtures } from "../helpers/talent-block-fixtures";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// Round 4 set 3 (D, decision 7) — blocking with a reason: input checks, the
// report a block can file (alsoReport), and the admin-only reads. The cascade
// itself is in talent-block.spec.
// =============================================================================

const PHONE_PREFIX = "+2010778318";
const BLOCK_LIST_MAX = 200;

describe("integration — talent block input, report and admin read (round 4 set 3)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let redis: RedisService;
  let seed: TalentBlockFixtures;

  const server = () => ctx.app.getHttpServer();
  const reportsBy = (reporterId: string) =>
    prisma.report.findMany({ where: { reporterId } });
  const blockedBy = async (talentId: string) =>
    (await prisma.talentProfile.findUniqueOrThrow({ where: { id: talentId } }))
      .blockedProducers;

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    redis = ctx.app.get(RedisService);
    seed = new TalentBlockFixtures(ctx.app, PHONE_PREFIX);
  });

  afterAll(async () => {
    await seed.cleanup();
    await ctx.close();
  });

  beforeEach(async () => {
    await redis.getClient().flushdb();
    await seed.cleanup();
  });

  // ===========================================================================
  // Input
  // ===========================================================================

  it("answers 400 on path ['note'] for OTHER without a note", async () => {
    const talent = await seed.talent();
    const producer = await seed.producer();
    const res = await seed
      .block(talent, {
        producerId: producer.profileId,
        reason: "OTHER",
        note: "   ",
      })
      .expect(400);
    expect(res.body.code).toBe("VALIDATION_FAILED");
    expect(res.body.params.issues[0].path).toEqual(["note"]);
    expect(await blockedBy(talent.profileId)).toEqual([]);
  });

  it("answers 404 NOT_FOUND for an unknown producer and blocks nothing", async () => {
    const talent = await seed.talent();
    const res = await seed
      .block(talent, { producerId: "no-such-producer" })
      .expect(404);
    expect(res.body.code).toBe("NOT_FOUND");
    expect(await blockedBy(talent.profileId)).toEqual([]);
    expect(
      await prisma.talentProducerBlock.count({
        where: { talentId: talent.profileId },
      }),
    ).toBe(0);
  });

  it("still answers 409 TALENT_BLOCK_LIMIT on a full list, before any cascade", async () => {
    const w = await seed.world();
    const full = Array.from({ length: BLOCK_LIST_MAX }, (_, i) => `gone-${i}`);
    await prisma.talentProfile.update({
      where: { id: w.talent.profileId },
      data: { blockedProducers: full },
    });
    const res = await seed
      .block(w.talent, { producerId: w.producer.profileId })
      .expect(409);
    expect(res.body.code).toBe("TALENT_BLOCK_LIMIT");
    const app = await prisma.application.findUniqueOrThrow({
      where: { id: w.a1.id },
    });
    expect(app.status).toBe("SUBMITTED");
    expect(
      await prisma.talentProducerBlock.count({
        where: { talentId: w.talent.profileId },
      }),
    ).toBe(0);
  });

  // ===========================================================================
  // alsoReport
  // ===========================================================================

  it("files a report from the block, with the mapped reason, HIGH, and the block reason", async () => {
    const talent = await seed.talent();
    const producer = await seed.producer();
    const res = await seed
      .block(talent, {
        producerId: producer.profileId,
        reason: "HARASSMENT",
        note: "kept calling at night",
        alsoReport: true,
      })
      .expect(200);
    expect(res.body.reportId).toEqual(expect.any(String));
    const report = await prisma.report.findUniqueOrThrow({
      where: { id: res.body.reportId },
    });
    expect(report).toMatchObject({
      reporterId: talent.userId,
      subjectType: "PRODUCER_PROFILE",
      subjectId: producer.profileId,
      reason: "HARASSMENT",
      notes: "kept calling at night",
      priority: "HIGH",
      status: "OPEN",
      source: "BLOCK",
      blockReason: "HARASSMENT",
    });

    // Moderation sees where it came from and why.
    const queue = await request(server())
      .get("/v1/admin/reports")
      .set("Authorization", `Bearer ${await seed.adminToken()}`)
      .expect(200);
    const item = queue.body.items.find(
      (i: { id: string }) => i.id === res.body.reportId,
    );
    expect(item).toMatchObject({ source: "BLOCK", blockReason: "HARASSMENT" });
  });

  it("maps SCAM to FAKE_PROFILE at normal priority", async () => {
    const talent = await seed.talent();
    const producer = await seed.producer();
    const res = await seed
      .block(talent, {
        producerId: producer.profileId,
        reason: "SCAM",
        alsoReport: true,
      })
      .expect(200);
    const report = await prisma.report.findUniqueOrThrow({
      where: { id: res.body.reportId },
    });
    expect(report).toMatchObject({
      reason: "FAKE_PROFILE",
      priority: "NORMAL",
      notes: null,
      blockReason: "SCAM",
    });
  });

  it("carries a HARASSMENT block onto the talent's open DIRECT report instead of filing a second one", async () => {
    const talent = await seed.talent();
    const producer = await seed.producer();
    const direct = await request(server())
      .post("/v1/reports")
      .set("Authorization", `Bearer ${talent.token}`)
      .send({
        subjectType: "PRODUCER_PROFILE",
        subjectId: producer.profileId,
        reason: "SPAM",
      });
    expect(direct.status).toBe(201);
    expect(direct.body.priority).toBe("NORMAL");

    const res = await seed
      .block(talent, {
        producerId: producer.profileId,
        reason: "HARASSMENT",
        alsoReport: true,
      })
      .expect(200);
    expect(res.body.reportId).toBe(direct.body.id);
    const reports = await reportsBy(talent.userId);
    expect(reports).toHaveLength(1);
    // Raised and given the block reason; filed as it was otherwise.
    expect(reports[0]).toMatchObject({
      source: "DIRECT",
      reason: "SPAM",
      priority: "HIGH",
      blockReason: "HARASSMENT",
    });
  });

  it("raises the first block's open report when a repeat block turns PAYMENT into HARASSMENT", async () => {
    const talent = await seed.talent();
    const producer = await seed.producer();
    const first = await seed
      .block(talent, {
        producerId: producer.profileId,
        reason: "PAYMENT",
        alsoReport: true,
      })
      .expect(200);
    expect(await reportsBy(talent.userId)).toEqual([
      expect.objectContaining({
        id: first.body.reportId,
        source: "BLOCK",
        reason: "OTHER",
        priority: "NORMAL",
        blockReason: "PAYMENT",
      }),
    ]);

    const repeat = await seed
      .block(talent, {
        producerId: producer.profileId,
        reason: "HARASSMENT",
        alsoReport: true,
      })
      .expect(200);
    expect(repeat.body.reportId).toBe(first.body.reportId);
    // Priority follows the new reason; the report keeps the reason it was
    // filed with, and the block row (the admin block list) has the new one.
    expect(await reportsBy(talent.userId)).toEqual([
      expect.objectContaining({
        id: first.body.reportId,
        source: "BLOCK",
        priority: "HIGH",
        blockReason: "PAYMENT",
      }),
    ]);
    const row = await prisma.talentProducerBlock.findUniqueOrThrow({
      where: {
        talentId_producerId: {
          talentId: talent.profileId,
          producerId: producer.profileId,
        },
      },
    });
    expect(row.reason).toBe("HARASSMENT");
  });

  it("reports the stored reason and note when a repeat block asks for a report without them", async () => {
    const talent = await seed.talent();
    const producer = await seed.producer();
    await seed
      .block(talent, {
        producerId: producer.profileId,
        reason: "OTHER",
        note: "asked me to pay for the audition",
      })
      .expect(200);
    expect(await reportsBy(talent.userId)).toEqual([]);

    const res = await seed
      .block(talent, { producerId: producer.profileId, alsoReport: true })
      .expect(200);
    expect(await reportsBy(talent.userId)).toEqual([
      expect.objectContaining({
        id: res.body.reportId,
        source: "BLOCK",
        reason: "OTHER",
        notes: "asked me to pay for the audition",
        blockReason: "OTHER",
      }),
    ]);
  });

  // ===========================================================================
  // Admin read
  // ===========================================================================

  it("shows admins the block reasons, filtered and paginated; nobody else", async () => {
    const talent = await seed.talent();
    const second = await seed.talent("Omar Test");
    const a = await seed.producer("Alpha Films");
    const b = await seed.producer("Beta Films");
    await seed
      .block(talent, {
        producerId: a.profileId,
        reason: "OTHER",
        note: "asked for photos",
      })
      .expect(200);
    await seed.block(talent, { producerId: b.profileId }).expect(200);
    await seed
      .block(second, { producerId: a.profileId, reason: "UNSAFE" })
      .expect(200);

    const admin = await seed.adminToken();
    const list = (query: string) =>
      request(server())
        .get(`/v1/admin/talent-blocks${query}`)
        .set("Authorization", `Bearer ${admin}`)
        .expect(200);
    const talentIds = (body: { items: { talent: { id: string } }[] }) =>
      body.items.map((i) => i.talent.id);

    const byProducer = await list(`?producerId=${a.profileId}`);
    expect(byProducer.body.total).toBe(2);
    // Newest first.
    expect(talentIds(byProducer.body)).toEqual([
      second.profileId,
      talent.profileId,
    ]);
    expect(byProducer.body.items[1]).toEqual({
      talent: {
        id: talent.profileId,
        userId: talent.userId,
        displayName: "Sara Test",
      },
      producer: {
        id: a.profileId,
        userId: a.userId,
        companyName: "Alpha Films",
      },
      reason: "OTHER",
      note: "asked for photos",
      // Set 3 follow-up: what the block did (nothing to undo here) and no
      // report (talent-block-admin-row.spec has the rest).
      cascade: {
        withdrawnApplications: 0,
        declinedBookings: 0,
        declinedInvitations: 0,
        closedThreads: 0,
        cancelledBookings: 0,
      },
      reportId: null,
      createdAt: expect.any(String),
      updatedAt: expect.any(String),
    });

    const byTalent = await list(`?talentId=${talent.profileId}`);
    expect(byTalent.body.total).toBe(2);
    const byReason = await list(`?reason=UNSAFE&producerId=${a.profileId}`);
    expect(talentIds(byReason.body)).toEqual([second.profileId]);

    const paged = await list(`?producerId=${a.profileId}&pageSize=1&page=2`);
    expect(paged.body).toMatchObject({ total: 2, page: 2, pageSize: 1 });
    expect(talentIds(paged.body)).toEqual([talent.profileId]);

    for (const token of [talent.token, a.token]) {
      await request(server())
        .get("/v1/admin/talent-blocks")
        .set("Authorization", `Bearer ${token}`)
        .expect(403);
    }
  });
});
