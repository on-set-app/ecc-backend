import request from "supertest";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TalentBlockFixtures } from "../helpers/talent-block-fixtures";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// Round 4 set 3 (D, decision 7) — blocking with a reason: the cascade.
// -----------------------------------------------------------------------------
// POST /v1/talents/me/block runs one transaction: block list + block row
// (reason, note) + cascade (offers, applications, tape requests, invitations,
// threads) + optional report. After commit: one neutral TALENT_UNAVAILABLE
// per affected project and none of the per-item notices. Validation, the
// report and the admin read are in talent-block-report.spec.
// =============================================================================

const PHONE_PREFIX = "+2010778316";
const FAIL_TRIGGER = "w4_block_cascade_fail";

describe("integration — talent block cascade (round 4 set 3)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let redis: RedisService;
  let seed: TalentBlockFixtures;

  const pairKey = (talentId: string, producerId: string) => ({
    talentId_producerId: { talentId, producerId },
  });
  const statusOf = async (
    model: "application" | "booking" | "tapeRequest" | "invitation",
    id: string,
  ) => {
    const delegate = prisma[model] as unknown as {
      findUniqueOrThrow(args: object): Promise<{ status: string }>;
    };
    return (await delegate.findUniqueOrThrow({ where: { id } })).status;
  };

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    redis = ctx.app.get(RedisService);
    seed = new TalentBlockFixtures(ctx.app, PHONE_PREFIX);
  });

  afterAll(async () => {
    await prisma.$executeRawUnsafe(
      `DROP TRIGGER IF EXISTS ${FAIL_TRIGGER} ON "Invitation"`,
    );
    await seed.cleanup();
    await ctx.close();
  });

  beforeEach(async () => {
    await redis.getClient().flushdb();
    await seed.cleanup();
  });

  it("runs the whole cascade for the set-2 body { producerId } and answers 200", async () => {
    const w = await seed.world();
    const res = await seed.block(w.talent, {
      producerId: w.producer.profileId,
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      withdrawnApplications: 2,
      declinedBookings: 1,
      cancelledBookings: 0,
      declinedInvitations: 1,
      closedThreads: 2,
      reportId: null,
    });

    // Block list (what every reader uses) and the row, without a reason.
    const talent = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: w.talent.profileId },
    });
    expect(talent.blockedProducers).toEqual([w.producer.profileId]);
    const row = await prisma.talentProducerBlock.findUniqueOrThrow({
      where: pairKey(w.talent.profileId, w.producer.profileId),
    });
    expect(row).toMatchObject({ reason: null, note: null });

    // Applications: open ones withdrawn, the booked one and the other
    // producer's kept.
    expect(await statusOf("application", w.a1.id)).toBe("WITHDRAWN");
    expect(await statusOf("application", w.a2.id)).toBe("WITHDRAWN");
    expect(await statusOf("application", w.a3.id)).toBe("BOOKED");
    expect(await statusOf("application", w.otherApp.id)).toBe("SUBMITTED");

    // Offers: ISSUED declined (with the decline counter), ACCEPTED in force
    // (its shoot has ended; see block-after-booking.spec for an upcoming one).
    const issued = await prisma.booking.findUniqueOrThrow({
      where: { id: w.issued.id },
    });
    expect(issued).toMatchObject({ status: "DECLINED", declineReason: null });
    expect(issued.declinedAt).not.toBeNull();
    const a2 = await prisma.application.findUniqueOrThrow({
      where: { id: w.a2.id },
    });
    expect(a2.declinedBookingCount).toBe(1);
    expect(await statusOf("booking", w.accepted.id)).toBe("ACCEPTED");

    // Tape request declined.
    const tape = await prisma.tapeRequest.findUniqueOrThrow({
      where: { id: w.tapeRequest.id },
    });
    expect(tape.status).toBe("DECLINED");
    expect(tape.declinedAt).not.toBeNull();

    // Invitations: this producer's PENDING one declined, the rest kept.
    expect(await statusOf("invitation", w.pendingInvite.id)).toBe("DECLINED");
    expect(await statusOf("invitation", w.acceptedInvite.id)).toBe("ACCEPTED");
    expect(await statusOf("invitation", w.otherInvite.id)).toBe("PENDING");

    // Threads: both closed and archived. Posting answers the producer as any
    // closed thread does (round 4 simplification 02: never THREAD_BLOCKED).
    const threads = await prisma.thread.findMany({
      where: { id: { in: [w.t2.id, w.t3.id] } },
    });
    expect(threads).toHaveLength(2);
    for (const t of threads) {
      expect(t.closedAt).not.toBeNull();
      expect(t.conversationStatus).toBe("ARCHIVED");
    }
    const post = await request(ctx.app.getHttpServer())
      .post(`/v1/threads/${w.t3.id}/messages`)
      .set("Authorization", `Bearer ${w.producer.token}`)
      .send({ body: "hello" })
      .expect(409);
    expect(post.body.code).toBe("THREAD_CLOSED");
  });

  it("sends one neutral notice per affected project and none of the per-item notices", async () => {
    const w = await seed.world();
    await seed
      .block(w.talent, { producerId: w.producer.profileId })
      .expect(200);

    const rows = await prisma.notification.findMany({
      where: { userId: { in: [w.producer.userId, w.talent.userId] } },
    });
    // Cairo Nights (applications, offer, tape) and Red Sea (invitation).
    // Nile Ad only lost its thread: the booking stands, so no notice.
    expect(rows.map((r) => r.type)).toEqual([
      "TALENT_UNAVAILABLE",
      "TALENT_UNAVAILABLE",
    ]);
    const { nights, redSea } = w.projects;
    expect(
      rows.map((r) => [r.userId, r.subjectType, r.subjectId, r.actionRoute]),
    ).toEqual(
      expect.arrayContaining([
        [
          w.producer.userId,
          "project",
          nights.projectId,
          `/projects/${nights.projectId}`,
        ],
        [
          w.producer.userId,
          "project",
          redSea.projectId,
          `/projects/${redSea.projectId}`,
        ],
      ]),
    );
    expect(rows.map((r) => r.body).sort()).toEqual([
      "Sara Test is no longer available for Cairo Nights.",
      "Sara Test is no longer available for Red Sea.",
    ]);
    for (const row of rows) {
      expect(row.priority).toBe("STANDARD");
      expect(`${row.title} ${row.body}`).not.toMatch(/block|reason/i);
    }

    // No thread SYSTEM lines either.
    const messages = await prisma.message.count({
      where: { threadId: { in: [w.t2.id, w.t3.id] } },
    });
    expect(messages).toBe(0);
  });

  it("re-runs on a repeat block: 200, zero counts, no notice, reason updated when sent", async () => {
    const w = await seed.world();
    const T = w.talent.profileId;
    const P = w.producer.profileId;
    await seed
      .block(w.talent, { producerId: P, reason: "OTHER", note: "rude on set" })
      .expect(200);
    await prisma.notification.deleteMany({
      where: { userId: w.producer.userId },
    });

    const again = await seed.block(w.talent, { producerId: P }).expect(200);
    expect(again.body).toEqual({
      withdrawnApplications: 0,
      declinedBookings: 0,
      cancelledBookings: 0,
      declinedInvitations: 0,
      closedThreads: 0,
      reportId: null,
    });
    // Nothing sent: the stored reason and note stay.
    expect(
      await prisma.talentProducerBlock.findUniqueOrThrow({
        where: pairKey(T, P),
      }),
    ).toMatchObject({ reason: "OTHER", note: "rude on set" });

    await seed
      .block(w.talent, { producerId: P, reason: "PAYMENT" })
      .expect(200);
    expect(
      await prisma.talentProducerBlock.findUniqueOrThrow({
        where: pairKey(T, P),
      }),
    ).toMatchObject({ reason: "PAYMENT", note: "rude on set" });

    // An invitation sent since the first block is caught by the re-run.
    const late = await seed.project(P, "Late Call");
    await seed.invite(late.roleId, T, P);
    const third = await seed.block(w.talent, { producerId: P }).expect(200);
    expect(third.body.declinedInvitations).toBe(1);

    const notices = await prisma.notification.findMany({
      where: { userId: w.producer.userId },
    });
    expect(notices.map((n) => n.subjectId)).toEqual([late.projectId]);
    const talent = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: T },
    });
    expect(talent.blockedProducers).toEqual([P]);
  });

  it("rolls everything back when a step fails: no block, no row, no report, no notices", async () => {
    const w = await seed.world();
    await prisma.$executeRawUnsafe(
      `CREATE OR REPLACE FUNCTION ${FAIL_TRIGGER}() RETURNS trigger AS $$
       BEGIN RAISE EXCEPTION 'simulated cascade failure'; END; $$ LANGUAGE plpgsql`,
    );
    // Invitations are declined after offers, applications and tapes moved.
    await prisma.$executeRawUnsafe(
      `CREATE TRIGGER ${FAIL_TRIGGER} BEFORE UPDATE ON "Invitation"
       FOR EACH ROW EXECUTE FUNCTION ${FAIL_TRIGGER}()`,
    );
    try {
      const res = await seed.block(w.talent, {
        producerId: w.producer.profileId,
        reason: "HARASSMENT",
        alsoReport: true,
      });
      expect(res.status).toBe(500);
    } finally {
      await prisma.$executeRawUnsafe(
        `DROP TRIGGER IF EXISTS ${FAIL_TRIGGER} ON "Invitation"`,
      );
    }

    const talent = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: w.talent.profileId },
    });
    expect(talent.blockedProducers).toEqual([]);
    expect(
      await prisma.talentProducerBlock.count({
        where: { talentId: w.talent.profileId },
      }),
    ).toBe(0);
    expect(await statusOf("application", w.a1.id)).toBe("SUBMITTED");
    expect(await statusOf("application", w.a2.id)).toBe("SHORTLISTED");
    const a2 = await prisma.application.findUniqueOrThrow({
      where: { id: w.a2.id },
    });
    expect(a2.declinedBookingCount).toBe(0);
    expect(await statusOf("booking", w.issued.id)).toBe("ISSUED");
    expect(await statusOf("tapeRequest", w.tapeRequest.id)).toBe("REQUESTED");
    expect(await statusOf("invitation", w.pendingInvite.id)).toBe("PENDING");
    expect(
      await prisma.thread.count({
        where: { id: { in: [w.t2.id, w.t3.id] }, closedAt: null },
      }),
    ).toBe(2);
    expect(
      await prisma.report.count({ where: { reporterId: w.talent.userId } }),
    ).toBe(0);
    expect(
      await prisma.notification.count({
        where: { userId: { in: [w.producer.userId, w.talent.userId] } },
      }),
    ).toBe(0);
  });

  // Round 4 simplification 02: closed threads stay closed after an unblock
  // (QA 2026-11-02 N-3 used to reopen the booked one).
  it("unblock drops the row and leaves every closed thread and withdrawn item as it is", async () => {
    const w = await seed.world();
    await seed
      .block(w.talent, {
        producerId: w.producer.profileId,
        reason: "UNPROFESSIONAL",
      })
      .expect(200);
    await request(ctx.app.getHttpServer())
      .delete(`/v1/talents/me/block/${w.producer.profileId}`)
      .set("Authorization", `Bearer ${w.talent.token}`)
      .expect(204);

    expect(
      await prisma.talentProducerBlock.count({
        where: { talentId: w.talent.profileId },
      }),
    ).toBe(0);
    const talent = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: w.talent.profileId },
    });
    expect(talent.blockedProducers).toEqual([]);

    const booked = await prisma.thread.findUniqueOrThrow({
      where: { id: w.t3.id },
    });
    expect(booked.closedAt).not.toBeNull();
    expect(booked.conversationStatus).toBe("ARCHIVED");
    const withdrawn = await prisma.thread.findUniqueOrThrow({
      where: { id: w.t2.id },
    });
    expect(withdrawn.closedAt).not.toBeNull();
    expect(await statusOf("application", w.a2.id)).toBe("WITHDRAWN");
  });
});
