import request from "supertest";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import {
  TalentBlockFixtures,
  type BlockParty,
} from "../helpers/talent-block-fixtures";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// Round 4 set 3 follow-up — what a block did, on its admin row.
// -----------------------------------------------------------------------------
// Every block goes through POST /v1/talents/me/block and every read through
// GET /v1/admin/talent-blocks. The row keeps the cascade counts, totalled
// over the block's requests (a repeat adds its run's), and the report the
// latest alsoReport run filed or matched (a run without it keeps the link).
// A block from before this change shows cascade null; deleting the report
// clears the link; unblocking and blocking again starts over.
// =============================================================================

const PHONE_PREFIX = "+2010778642";

const NONE = {
  withdrawnApplications: 0,
  declinedBookings: 0,
  declinedInvitations: 0,
  closedThreads: 0,
  cancelledBookings: 0,
};

interface AdminRow {
  talent: { id: string };
  producer: { id: string };
  reason: string | null;
  cascade: typeof NONE | null;
  reportId: string | null;
  updatedAt: string;
}

describe("integration — talent block admin row: cascade and report (round 4 set 3)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let redis: RedisService;
  let seed: TalentBlockFixtures;
  let adminToken: string;

  const server = () => ctx.app.getHttpServer();

  /** The pair's row as the admin list shows it. */
  async function adminRow(talent: BlockParty, producerId: string) {
    const res = await request(server())
      .get(`/v1/admin/talent-blocks?talentId=${talent.profileId}`)
      .set("Authorization", `Bearer ${adminToken}`)
      .expect(200);
    const rows = (res.body.items as AdminRow[]).filter(
      (r) => r.producer.id === producerId,
    );
    expect(rows).toHaveLength(1);
    return rows[0];
  }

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
    adminToken = await seed.adminToken();
  });

  it("keeps the first block's counts, as the talent was told, and no report", async () => {
    const w = await seed.world();
    const res = await seed
      .block(w.talent, { producerId: w.producer.profileId })
      .expect(200);
    const { reportId, ...counts } = res.body;
    expect(reportId).toBeNull();

    const row = await adminRow(w.talent, w.producer.profileId);
    expect(row.cascade).toEqual(counts);
    expect(row.cascade).toEqual({
      withdrawnApplications: 2,
      declinedBookings: 1,
      declinedInvitations: 1,
      closedThreads: 2,
      cancelledBookings: 0,
    });
    expect(row.reportId).toBeNull();
  });

  it("adds a repeat block's run to the totals and links the report it files", async () => {
    const w = await seed.world();
    const T = w.talent.profileId;
    const P = w.producer.profileId;
    await seed
      .block(w.talent, { producerId: P, reason: "PAYMENT" })
      .expect(200);
    const first = await adminRow(w.talent, P);

    // The talent comes back only to report: nothing left to undo.
    const reported = await seed
      .block(w.talent, { producerId: P, alsoReport: true })
      .expect(200);
    expect(reported.body).toMatchObject({
      ...NONE,
      reportId: expect.any(String),
    });
    const afterReport = await adminRow(w.talent, P);
    expect(afterReport.cascade).toEqual(first.cascade);
    expect(afterReport.reportId).toBe(reported.body.reportId);
    // A bare repeat still leaves updatedAt where it was.
    expect(afterReport.updatedAt).toBe(first.updatedAt);

    // An invitation sent since then: the next run declines it and adds it.
    const late = await seed.project(P, "Late Call");
    await seed.invite(late.roleId, T, P);
    const third = await seed.block(w.talent, { producerId: P }).expect(200);
    expect(third.body).toEqual({
      ...NONE,
      declinedInvitations: 1,
      reportId: null,
    });
    const after = await adminRow(w.talent, P);
    expect(after.cascade).toEqual({
      withdrawnApplications: 2,
      declinedBookings: 1,
      declinedInvitations: 2,
      closedThreads: 2,
      cancelledBookings: 0,
    });
    // A run without alsoReport keeps the link.
    expect(after.reportId).toBe(reported.body.reportId);
  });

  it("links the talent's open DIRECT report a block matched", async () => {
    const talent = await seed.talent();
    const producer = await seed.producer();
    const direct = await request(server())
      .post("/v1/reports")
      .set("Authorization", `Bearer ${talent.token}`)
      .send({
        subjectType: "PRODUCER_PROFILE",
        subjectId: producer.profileId,
        reason: "SPAM",
      })
      .expect(201);
    await seed
      .block(talent, {
        producerId: producer.profileId,
        reason: "SCAM",
        alsoReport: true,
      })
      .expect(200);
    const row = await adminRow(talent, producer.profileId);
    expect(row).toMatchObject({ cascade: NONE, reportId: direct.body.id });
  });

  it("moves the link to a newer report once the first is decided", async () => {
    const talent = await seed.talent();
    const producer = await seed.producer();
    const P = producer.profileId;
    const first = await seed
      .block(talent, { producerId: P, reason: "PAYMENT", alsoReport: true })
      .expect(200);
    await request(server())
      .post(`/v1/admin/reports/${first.body.reportId}/resolve`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ action: "DISMISS" })
      .expect(200);
    const second = await seed
      .block(talent, { producerId: P, alsoReport: true })
      .expect(200);
    expect(second.body.reportId).not.toBe(first.body.reportId);
    expect((await adminRow(talent, P)).reportId).toBe(second.body.reportId);
  });

  it("shows cascade null for a block from before the change, and still links a report", async () => {
    const w = await seed.world();
    const P = w.producer.profileId;
    await seed.block(w.talent, { producerId: P }).expect(200);
    // What the migration leaves on an older row: no counts, no link.
    await prisma.$executeRaw`
      UPDATE "TalentProducerBlock"
      SET "withdrawnApplications" = NULL, "declinedBookings" = NULL,
          "declinedInvitations" = NULL, "closedThreads" = NULL,
          "cancelledBookings" = NULL
      WHERE "talentId" = ${w.talent.profileId} AND "producerId" = ${P}`;
    expect(await adminRow(w.talent, P)).toMatchObject({
      cascade: null,
      reportId: null,
    });

    // A repeat that undoes something does not invent a partial total.
    const late = await seed.project(P, "Late Call");
    await seed.invite(late.roleId, w.talent.profileId, P);
    const repeat = await seed
      .block(w.talent, { producerId: P, alsoReport: true })
      .expect(200);
    expect(repeat.body.declinedInvitations).toBe(1);
    expect(await adminRow(w.talent, P)).toMatchObject({
      cascade: null,
      reportId: repeat.body.reportId,
    });
  });

  it("clears the link when the report is deleted, and keeps the block", async () => {
    const talent = await seed.talent();
    const producer = await seed.producer();
    const res = await seed
      .block(talent, {
        producerId: producer.profileId,
        reason: "UNSAFE",
        alsoReport: true,
      })
      .expect(200);
    await prisma.report.delete({ where: { id: res.body.reportId } });
    expect(await adminRow(talent, producer.profileId)).toMatchObject({
      reason: "UNSAFE",
      cascade: NONE,
      reportId: null,
    });
  });

  it("starts over after an unblock: the new block has only its own run", async () => {
    const w = await seed.world();
    const P = w.producer.profileId;
    await seed.block(w.talent, { producerId: P, alsoReport: true }).expect(200);
    await request(server())
      .delete(`/v1/talents/me/block/${P}`)
      .set("Authorization", `Bearer ${w.talent.token}`)
      .expect(204);

    // The unblock reopened nothing (round 4 simplification 02), so blocking
    // again has nothing left to do, and the row starts from zero.
    const again = await seed.block(w.talent, { producerId: P }).expect(200);
    expect(again.body).toEqual({
      ...NONE,
      reportId: null,
    });
    expect(await adminRow(w.talent, P)).toMatchObject({
      cascade: NONE,
      reportId: null,
    });
  });

  it("refuses a partial or negative count set in the database", async () => {
    const talent = await seed.talent();
    const producer = await seed.producer();
    await seed.block(talent, { producerId: producer.profileId }).expect(200);
    const where = {
      talentId_producerId: {
        talentId: talent.profileId,
        producerId: producer.profileId,
      },
    };
    await expect(
      prisma.talentProducerBlock.update({
        where,
        data: { closedThreads: null },
      }),
    ).rejects.toThrow(/TalentProducerBlock_cascade_counts/);
    await expect(
      prisma.talentProducerBlock.update({
        where,
        data: { declinedBookings: -1 },
      }),
    ).rejects.toThrow(/TalentProducerBlock_cascade_counts/);
    // Round 4 simplification 02: the fifth count is held to the same rule.
    await expect(
      prisma.talentProducerBlock.update({
        where,
        data: { cancelledBookings: null },
      }),
    ).rejects.toThrow(/TalentProducerBlock_cascade_counts/);
    await expect(
      prisma.talentProducerBlock.update({
        where,
        data: { cancelledBookings: -1 },
      }),
    ).rejects.toThrow(/TalentProducerBlock_cascade_counts/);
  });
});
