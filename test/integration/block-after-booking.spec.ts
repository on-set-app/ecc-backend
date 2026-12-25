import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { Prisma } from "@prisma/client";
import request from "supertest";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import {
  ENDED_SHOOT,
  TalentBlockFixtures,
  type BlockParty,
} from "../helpers/talent-block-fixtures";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// Round 4 simplification 02 — blocking after a booking.
// -----------------------------------------------------------------------------
//   - a block cancels the pair's ACCEPTED bookings whose shoot has not ended
//     (reason BLOCKED, seen by the talent only); the producer gets one
//     neutral notice per booking, in either language;
//   - bookings whose shoot ended stay as they are, and every action on them
//     answers 403 BOOKING_CLOSED for both sides while the block lasts
//     (ratings included); an unblock opens them again;
//   - producer changes to the talent's applications answer 403
//     APPLICATION_CLOSED; reads still work;
//   - a thread closed by the block reads closedByBlock for the talent only,
//     and stays closed after an unblock;
//   - the preview lists exactly what the block then cancels;
//   - a blocked pair's bookings do not count as booked for the producer
//     (the Booked folder included); the talent's credits keep them;
//   - a cancelled booking frees its role seat; the admin block row counts
//     the cancelled bookings;
//   - the talent cannot apply to a producer they blocked;
//   - cancelledByViewer says who cancelled, from each side;
//   - the application view gives its current booking's status, so the
//     booking of an application the block withdrew reads CANCELLED;
//   - an accept racing the block ends one consistent way or the other;
//   - the migration's backfill marks only what the data proves.
// =============================================================================

const PHONE_PREFIX = "+2010778651";
const QUEUE_WAIT_MS = 5_000;
const POLL_MS = 20;
const TX_OPTIONS = { timeout: 20_000, maxWait: 5_000 };
const DAY_MS = 86_400_000;

/** A shoot a month out: a block cancels its ACCEPTED booking. */
function upcomingShoot() {
  const start = new Date(
    Math.floor(Date.now() / DAY_MS) * DAY_MS + 30 * DAY_MS,
  );
  return { start, end: new Date(start.getTime() + 2 * DAY_MS) };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Nothing in a producer-facing body may hint at a block. */
const BLOCK_WORDS = /block|حظر|بلوك|بلّوك/i;

type BookingSeedStatus = "ISSUED" | "ACCEPTED" | "COMPLETED";

describe("integration — blocking after a booking (round 4 simplification 02)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let redis: RedisService;
  let seed: TalentBlockFixtures;

  const http = () => request(ctx.app.getHttpServer());
  const bearer = (party: BlockParty) => `Bearer ${party.token}`;

  async function pair() {
    return { talent: await seed.talent(), producer: await seed.producer() };
  }

  /** A project with one role, an application, a booking and its thread. */
  async function booked(
    talent: BlockParty,
    producer: BlockParty,
    title: string,
    status: BookingSeedStatus,
    shoot: { start: Date; end: Date | null } | undefined,
  ) {
    const role = await seed.project(producer.profileId, title, shoot);
    const app = await seed.apply(
      role.roleId,
      talent.profileId,
      status === "ISSUED" ? "SHORTLISTED" : "BOOKED",
    );
    const now = new Date();
    const booking = await prisma.booking.create({
      data: {
        applicationId: app.id,
        roleId: role.roleId,
        talentId: talent.profileId,
        producerId: producer.profileId,
        status,
        agreedPayStatus: "PAID",
        agreedPayAmountEgp: 5000,
        ...(status !== "ISSUED" && { acceptedAt: now }),
        ...(status === "COMPLETED" && { completedAt: now }),
      },
    });
    const thread = await seed.thread(
      app.id,
      talent.profileId,
      producer.profileId,
      status === "ACCEPTED" ? "CONFIRMED" : "PENDING",
    );
    return { ...role, app, booking, thread };
  }

  const block = (talent: BlockParty, producer: BlockParty) =>
    seed.block(talent, { producerId: producer.profileId });

  const unblock = (talent: BlockParty, producer: BlockParty) =>
    http()
      .delete(`/v1/talents/me/block/${producer.profileId}`)
      .set("Authorization", bearer(talent))
      .expect(204);

  const preview = (talent: BlockParty, producer: BlockParty) =>
    http()
      .get(`/v1/talents/me/block-preview?producerId=${producer.profileId}`)
      .set("Authorization", bearer(talent));

  const talentBooking = (talent: BlockParty, id: string) =>
    http()
      .get(`/v1/bookings/me/${id}`)
      .set("Authorization", bearer(talent))
      .expect(200);

  const producerBooking = (producer: BlockParty, id: string) =>
    http()
      .get(`/v1/bookings/${id}`)
      .set("Authorization", bearer(producer))
      .expect(200);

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
  // The cascade
  // ===========================================================================

  it("cancels the upcoming ACCEPTED booking, keeps the ended ones, and only the talent learns why", async () => {
    const { talent, producer } = await pair();
    const upcoming = await booked(
      talent,
      producer,
      "Nile Ad",
      "ACCEPTED",
      upcomingShoot(),
    );
    const ended = await booked(
      talent,
      producer,
      "Old Shoot",
      "ACCEPTED",
      ENDED_SHOOT,
    );
    const done = await booked(
      talent,
      producer,
      "Wrapped",
      "COMPLETED",
      ENDED_SHOOT,
    );

    const res = await block(talent, producer).expect(200);
    // `cancelledBookings` is a count. The cancelled booking's application
    // is withdrawn with it, and is not counted again as a withdrawal.
    expect(res.body).toEqual({
      withdrawnApplications: 0,
      declinedBookings: 0,
      cancelledBookings: 1,
      declinedInvitations: 0,
      closedThreads: 3,
      reportId: null,
    });

    const row = await prisma.booking.findUniqueOrThrow({
      where: { id: upcoming.booking.id },
    });
    expect(row).toMatchObject({
      status: "CANCELLED",
      cancelReasonCode: "BLOCKED",
      cancellationReason: null,
    });
    expect(row.cancelledAt).not.toBeNull();
    // The producer cancel's own side effects, then the cascade's withdrawal.
    expect(
      await prisma.application.findUniqueOrThrow({
        where: { id: upcoming.app.id },
      }),
    ).toMatchObject({ status: "WITHDRAWN", cancelledBookingCount: 1 });
    for (const [kept, status] of [
      [ended, "ACCEPTED"],
      [done, "COMPLETED"],
    ] as const) {
      expect(
        await prisma.booking.findUniqueOrThrow({
          where: { id: kept.booking.id },
        }),
      ).toMatchObject({ status, cancelReasonCode: null });
      expect(
        await prisma.application.findUniqueOrThrow({
          where: { id: kept.app.id },
        }),
      ).toMatchObject({ status: "BOOKED" });
    }

    const mine = await talentBooking(talent, upcoming.booking.id);
    expect(mine.body).toMatchObject({
      status: "CANCELLED",
      cancelReasonCode: "BLOCKED",
      cancellationReason: null,
      cancelledByViewer: false,
      closed: true,
    });
    const theirs = await producerBooking(producer, upcoming.booking.id);
    expect(theirs.body).toMatchObject({
      status: "CANCELLED",
      cancelReasonCode: null,
      cancellationReason: null,
      cancelledByViewer: false,
      closed: true,
    });
    expect(JSON.stringify(theirs.body)).not.toMatch(BLOCK_WORDS);

    // Nothing left to cancel.
    expect((await preview(talent, producer).expect(200)).body).toEqual({
      producerId: producer.profileId,
      cancelsBookings: [],
    });
  });

  it("tells the producer once per cancelled booking, neutrally, in English and Arabic", async () => {
    const { talent, producer } = await pair();
    const upcoming = await booked(
      talent,
      producer,
      "Nile Ad",
      "ACCEPTED",
      upcomingShoot(),
    );
    await block(talent, producer).expect(200);

    const rows = await prisma.notification.findMany({
      where: { userId: { in: [producer.userId, talent.userId] } },
    });
    // One notice, to the producer; no TALENT_UNAVAILABLE for the same
    // project and no BOOKING_CANCELLED to the talent.
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      userId: producer.userId,
      type: "PRODUCER_BOOKING_CANCELLED",
      subjectType: "booking",
      subjectId: upcoming.booking.id,
      actionRoute: `/applications/${upcoming.app.id}`,
      priority: "INSTANT",
    });

    const read = async () =>
      (
        await http()
          .get("/v1/notifications/me")
          .set("Authorization", bearer(producer))
          .expect(200)
      ).body.items[0] as { title: string; body: string };

    const en = await read();
    expect(en).toMatchObject({
      title: "Booking cancelled",
      body: "Your booking of Sara Test for Lead on Nile Ad was cancelled.",
    });
    await prisma.user.update({
      where: { id: producer.userId },
      data: { locale: "ar" },
    });
    const ar = await read();
    expect(ar).toMatchObject({
      title: "الحجز اتلغى",
      body: "حجز Sara Test لدور Lead في Nile Ad اتلغى.",
    });
    for (const n of [en, ar]) {
      expect(`${n.title} ${n.body}`).not.toMatch(BLOCK_WORDS);
    }
  });

  it("previews exactly what the block then cancels", async () => {
    const { talent, producer } = await pair();
    const other = await seed.producer("Other Studio");
    const shoot = upcomingShoot();
    const upcoming = await booked(talent, producer, "Nile Ad", "ACCEPTED", {
      start: shoot.start,
      end: null,
    });
    // A legacy project with no dates has not ended: cancelled too.
    const undated = await booked(
      talent,
      producer,
      "No Dates",
      "ACCEPTED",
      undefined,
    );
    await booked(talent, producer, "Old Shoot", "ACCEPTED", ENDED_SHOOT);
    await booked(talent, producer, "Offer", "ISSUED", upcomingShoot());
    await booked(talent, other, "Elsewhere", "ACCEPTED", upcomingShoot());

    const before = await preview(talent, producer).expect(200);
    expect(before.body).toEqual({
      producerId: producer.profileId,
      cancelsBookings: [
        {
          bookingId: upcoming.booking.id,
          projectTitle: "Nile Ad",
          roleTitle: "Lead",
          shootStart: shoot.start.toISOString(),
          shootEnd: null,
        },
        {
          bookingId: undated.booking.id,
          projectTitle: "No Dates",
          roleTitle: "Lead",
          shootStart: null,
          shootEnd: null,
        },
      ],
    });

    await block(talent, producer).expect(200);
    const cancelled = await prisma.booking.findMany({
      where: { talentId: talent.profileId, cancelReasonCode: "BLOCKED" },
      select: { id: true },
      orderBy: { id: "asc" },
    });
    expect(cancelled.map((b) => b.id)).toEqual(
      before.body.cancelsBookings
        .map((b: { bookingId: string }) => b.bookingId)
        .sort(),
    );

    // An unknown producer previews to an empty list, never an error.
    expect(
      (
        await http()
          .get("/v1/talents/me/block-preview?producerId=nobody")
          .set("Authorization", bearer(talent))
          .expect(200)
      ).body,
    ).toEqual({ producerId: "nobody", cancelsBookings: [] });
  });

  it("producers still cannot block or preview a block", async () => {
    const { talent, producer } = await pair();
    await http()
      .post("/v1/talents/me/block")
      .set("Authorization", bearer(producer))
      .send({ producerId: producer.profileId })
      .expect(403);
    await http()
      .get(`/v1/talents/me/block-preview?producerId=${producer.profileId}`)
      .set("Authorization", bearer(producer))
      .expect(403);
    expect(
      await prisma.talentProfile.findUniqueOrThrow({
        where: { id: talent.profileId },
      }),
    ).toMatchObject({ blockedProducers: [] });
  });

  // ===========================================================================
  // Closed while blocked
  // ===========================================================================

  it("answers 403 BOOKING_CLOSED to every action on an ended booking, both sides, ratings included; reads still work", async () => {
    const { talent, producer } = await pair();
    const ended = await booked(
      talent,
      producer,
      "Old Shoot",
      "ACCEPTED",
      ENDED_SHOOT,
    );
    const done = await booked(
      talent,
      producer,
      "Wrapped",
      "COMPLETED",
      ENDED_SHOOT,
    );
    await block(talent, producer).expect(200);

    const calls: Array<[string, BlockParty, string, object]> = [
      ["cancel", producer, `/v1/bookings/${ended.booking.id}/cancel`, {}],
      ["complete", producer, `/v1/bookings/${ended.booking.id}/complete`, {}],
      ["accept", talent, `/v1/bookings/${ended.booking.id}/accept`, {}],
      ["decline", talent, `/v1/bookings/${ended.booking.id}/decline`, {}],
      [
        "paid attestation",
        talent,
        `/v1/bookings/${done.booking.id}/paid-attestation`,
        { paidOnTime: true },
      ],
      [
        "talent rating",
        talent,
        `/v1/bookings/${done.booking.id}/rating`,
        { score: 5 },
      ],
      [
        "producer rating",
        producer,
        `/v1/bookings/${done.booking.id}/rating`,
        { score: 5 },
      ],
      [
        "new offer",
        producer,
        `/v1/applications/${ended.app.id}/book`,
        { note: "again?" },
      ],
    ];
    for (const [what, who, path, body] of calls) {
      const res = await http()
        .post(path)
        .set("Authorization", bearer(who))
        .send(body);
      expect({ what, status: res.status, code: res.body.code }).toEqual({
        what,
        status: 403,
        code: "BOOKING_CLOSED",
      });
      expect(JSON.stringify(res.body)).not.toMatch(BLOCK_WORDS);
    }

    // Nothing moved, nothing was rated.
    expect(
      await prisma.booking.findUniqueOrThrow({
        where: { id: ended.booking.id },
      }),
    ).toMatchObject({ status: "ACCEPTED" });
    expect(
      await prisma.booking.findUniqueOrThrow({
        where: { id: done.booking.id },
      }),
    ).toMatchObject({ status: "COMPLETED", paidOnTime: null });
    expect(
      await prisma.rating.count({ where: { bookingId: done.booking.id } }),
    ).toBe(0);

    // Reads work, marked closed for both.
    for (const id of [ended.booking.id, done.booking.id]) {
      expect((await talentBooking(talent, id)).body.closed).toBe(true);
      expect((await producerBooking(producer, id)).body.closed).toBe(true);
    }
    await http()
      .get(`/v1/bookings/${done.booking.id}/ratings`)
      .set("Authorization", bearer(producer))
      .expect(200);
  });

  it("opens the ended booking again after an unblock; the cancelled one stays cancelled and its thread stays closed", async () => {
    const { talent, producer } = await pair();
    const upcoming = await booked(
      talent,
      producer,
      "Nile Ad",
      "ACCEPTED",
      upcomingShoot(),
    );
    const ended = await booked(
      talent,
      producer,
      "Old Shoot",
      "ACCEPTED",
      ENDED_SHOOT,
    );
    await block(talent, producer).expect(200);
    await unblock(talent, producer);

    expect((await talentBooking(talent, ended.booking.id)).body.closed).toBe(
      false,
    );
    const completed = await http()
      .post(`/v1/bookings/${ended.booking.id}/complete`)
      .set("Authorization", bearer(producer))
      .send({})
      .expect(200);
    expect(completed.body).toMatchObject({
      status: "COMPLETED",
      closed: false,
    });
    await http()
      .post(`/v1/bookings/${ended.booking.id}/paid-attestation`)
      .set("Authorization", bearer(talent))
      .send({ paidOnTime: true })
      .expect(200);
    await http()
      .post(`/v1/bookings/${ended.booking.id}/rating`)
      .set("Authorization", bearer(talent))
      .send({ score: 4 })
      .expect(201);

    // The cancelled booking stays cancelled: an ordinary state conflict now.
    const again = await http()
      .post(`/v1/bookings/${upcoming.booking.id}/cancel`)
      .set("Authorization", bearer(producer))
      .send({})
      .expect(409);
    expect(again.body.code).toBe("BOOKING_INVALID_TRANSITION");
    expect(
      (await talentBooking(talent, upcoming.booking.id)).body,
    ).toMatchObject({
      status: "CANCELLED",
      cancelReasonCode: "BLOCKED",
      closed: false,
    });

    // Closed threads stay closed, and no longer read "closed by a block".
    for (const t of [upcoming.thread, ended.thread]) {
      const row = await prisma.thread.findUniqueOrThrow({
        where: { id: t.id },
      });
      expect(row.closedAt).not.toBeNull();
      const view = await http()
        .get(`/v1/threads/${t.id}`)
        .set("Authorization", bearer(talent))
        .expect(200);
      expect(view.body).toMatchObject({
        state: "CLOSED",
        closedByBlock: false,
      });
    }
  });

  it("reads closedByBlock true for the talent and false for the producer on the same thread", async () => {
    const { talent, producer } = await pair();
    const ended = await booked(
      talent,
      producer,
      "Old Shoot",
      "ACCEPTED",
      ENDED_SHOOT,
    );
    await block(talent, producer).expect(200);

    const detail = (who: BlockParty) =>
      http()
        .get(`/v1/threads/${ended.thread.id}`)
        .set("Authorization", bearer(who))
        .expect(200);
    const inboxRow = async (who: BlockParty) => {
      const res = await http()
        .get("/v1/threads/me?state=all")
        .set("Authorization", bearer(who))
        .expect(200);
      return res.body.items.find(
        (i: { id: string }) => i.id === ended.thread.id,
      );
    };

    expect((await detail(talent)).body).toMatchObject({
      state: "CLOSED",
      closedByBlock: true,
    });
    expect(await inboxRow(talent)).toMatchObject({ closedByBlock: true });
    const theirs = await detail(producer);
    expect(theirs.body).toMatchObject({
      state: "CLOSED",
      closedByBlock: false,
    });
    expect(await inboxRow(producer)).toMatchObject({ closedByBlock: false });
    // The thread's offer card: closed, and nothing names the block.
    expect(theirs.body.booking).toMatchObject({
      closed: true,
      cancelReasonCode: null,
    });
    // Nothing but the field's own name (false for every producer) says block.
    const { closedByBlock: _always, ...rest } = theirs.body;
    expect(JSON.stringify(rest)).not.toMatch(BLOCK_WORDS);
  });

  // ===========================================================================
  // The producer's side of the talent's applications
  // ===========================================================================

  it("refuses the producer's changes to the talent's applications with neutral codes; reads still work", async () => {
    const { talent, producer } = await pair();
    const ended = await booked(
      talent,
      producer,
      "Old Shoot",
      "ACCEPTED",
      ENDED_SHOOT,
    );
    const role = await seed.project(producer.profileId, "Cairo Nights");
    await block(talent, producer).expect(200);
    // An application that reached the producer after the block (the block
    // does not stop a talent applying; see the contract's open question).
    const late = await seed.apply(role.roleId, talent.profileId, "SUBMITTED");

    const post = (path: string, body: object = {}) =>
      http().post(path).set("Authorization", bearer(producer)).send(body);
    for (const [path, body] of [
      [`/v1/applications/${late.id}/shortlist`, {}],
      [`/v1/applications/${late.id}/reject`, {}],
      [`/v1/applications/${ended.app.id}/reject`, {}],
      [`/v1/applications/${late.id}/notes`, { body: "Good read" }],
    ] as const) {
      const res = await post(path, body);
      expect({ path, status: res.status, code: res.body.code }).toEqual({
        path,
        status: 403,
        code: "APPLICATION_CLOSED",
      });
      expect(JSON.stringify(res.body)).not.toMatch(BLOCK_WORDS);
    }
    const offer = await post(`/v1/applications/${late.id}/book`, {});
    expect(offer.status).toBe(403);
    expect(offer.body.code).toBe("BOOKING_CLOSED");

    // Bulk "Not this time": skipped, never a failed batch.
    const bulk = await post("/v1/applications/reject", {
      applicationIds: [late.id],
    }).expect(200);
    expect(bulk.body.results).toEqual([
      { applicationId: late.id, outcome: "SKIPPED", status: "SUBMITTED" },
    ]);
    expect(
      await prisma.application.findUniqueOrThrow({ where: { id: late.id } }),
    ).toMatchObject({ status: "SUBMITTED" });

    // Reads: the application and the producer's notes; the profile is the
    // usual neutral 404.
    await http()
      .get(`/v1/applications/${late.id}`)
      .set("Authorization", bearer(producer))
      .expect(200);
    await http()
      .get(`/v1/applications/${late.id}/notes`)
      .set("Authorization", bearer(producer))
      .expect(200);
    const profile = await http()
      .get(`/v1/talents/${talent.profileId}`)
      .set("Authorization", bearer(producer))
      .expect(404);
    expect(profile.body.code).toBe("TALENT_PROFILE_UNAVAILABLE");

    // After an unblock the same change works.
    await unblock(talent, producer);
    await post(`/v1/applications/${late.id}/reject`).expect(200);
  });

  // ===========================================================================
  // Booked counts
  // ===========================================================================

  it("does not count a blocked pair's bookings as booked for the producer; the talent's credits keep them; the Booked folder matches", async () => {
    const { talent, producer } = await pair();
    const done = await booked(
      talent,
      producer,
      "Wrapped",
      "COMPLETED",
      ENDED_SHOOT,
    );

    const counts = async () => {
      const stats = await http()
        .get(`/v1/projects/${done.projectId}/stats`)
        .set("Authorization", bearer(producer))
        .expect(200);
      const lifetime = await http()
        .get("/v1/producers/me/stats")
        .set("Authorization", bearer(producer))
        .expect(200);
      const page = await http()
        .get(`/v1/public/producers/${producer.profileId}`)
        .expect(200);
      const credits = await http()
        .get(`/v1/public/talents/${talent.profileId}/credits`)
        .expect(200);
      const folder = await http()
        .get(`/v1/projects/${done.projectId}/applications?folder=booked`)
        .set("Authorization", bearer(producer))
        .expect(200);
      return {
        booked: stats.body.booked,
        bookedFolder: folder.body.items.length,
        rolesCast: lifetime.body.rolesCast,
        talentBooked: lifetime.body.talentBooked,
        productionsTotal: page.body.productionsTotal,
        credits: credits.body.items.length,
      };
    };

    expect(await counts()).toEqual({
      booked: 1,
      bookedFolder: 1,
      rolesCast: 1,
      talentBooked: 1,
      productionsTotal: 1,
      credits: 1,
    });
    await block(talent, producer).expect(200);
    expect(await counts()).toEqual({
      booked: 0,
      bookedFolder: 0,
      rolesCast: 0,
      talentBooked: 0,
      productionsTotal: 0,
      credits: 1,
    });
    await unblock(talent, producer);
    expect(await counts()).toEqual({
      booked: 1,
      bookedFolder: 1,
      rolesCast: 1,
      talentBooked: 1,
      productionsTotal: 1,
      credits: 1,
    });
  });

  it("frees the role's seat when the block cancels its booking", async () => {
    const { talent, producer } = await pair();
    // A one-seat role (headcount 1), taken by the booking the block cancels.
    const upcoming = await booked(
      talent,
      producer,
      "Nile Ad",
      "ACCEPTED",
      upcomingShoot(),
    );
    const other = await seed.talent("Other Talent");
    const app = await seed.apply(
      upcoming.roleId,
      other.profileId,
      "SHORTLISTED",
    );
    const offer = await seed.offer(app, producer.profileId, "ISSUED");
    const accept = () =>
      http()
        .post(`/v1/bookings/${offer.id}/accept`)
        .set("Authorization", bearer(other))
        .send({});

    const full = await accept().expect(409);
    expect(full.body.code).toBe("BOOKING_ROLE_FULL");

    await block(talent, producer).expect(200);
    const res = await accept().expect(200);
    expect(res.body.status).toBe("ACCEPTED");
  });

  it("counts the cancelled bookings on the admin block row", async () => {
    const { talent, producer } = await pair();
    await booked(talent, producer, "Nile Ad", "ACCEPTED", upcomingShoot());
    await booked(talent, producer, "Desert Ad", "ACCEPTED", upcomingShoot());
    await booked(talent, producer, "Old Shoot", "ACCEPTED", ENDED_SHOOT);

    const res = await block(talent, producer).expect(200);
    expect(res.body.cancelledBookings).toBe(2);

    const admin = await http()
      .get(`/v1/admin/talent-blocks?talentId=${talent.profileId}`)
      .set("Authorization", `Bearer ${await seed.adminToken()}`)
      .expect(200);
    expect(admin.body.items).toHaveLength(1);
    expect(admin.body.items[0].cascade).toEqual({
      withdrawnApplications: res.body.withdrawnApplications,
      declinedBookings: res.body.declinedBookings,
      declinedInvitations: res.body.declinedInvitations,
      closedThreads: res.body.closedThreads,
      cancelledBookings: 2,
    });
  });

  it("refuses the talent's application to a producer they blocked, until an unblock", async () => {
    const { talent, producer } = await pair();
    const elsewhere = await seed.producer("Other Studio");
    await block(talent, producer).expect(200);
    const theirs = await seed.project(
      producer.profileId,
      "New Call",
      upcomingShoot(),
    );
    const others = await seed.project(
      elsewhere.profileId,
      "Open Call",
      upcomingShoot(),
    );
    const apply = (roleId: string) =>
      http()
        .post(`/v1/roles/${roleId}/applications`)
        .set("Authorization", bearer(talent))
        .send({ selectedMediaIds: [] });

    const refused = await apply(theirs.roleId).expect(403);
    expect(refused.body).toMatchObject({
      code: "APPLICATION_NOT_ALLOWED",
      params: { reason: "PRODUCER_BLOCKED" },
    });
    expect(
      await prisma.application.count({
        where: { roleId: theirs.roleId, talentId: talent.profileId },
      }),
    ).toBe(0);

    // Another producer's role is not affected.
    await apply(others.roleId).expect(201);

    await unblock(talent, producer);
    await apply(theirs.roleId).expect(201);
  });

  // ===========================================================================
  // Who cancelled
  // ===========================================================================

  it("says who cancelled from each side: the producer's cancel, the talent's withdrawal", async () => {
    const { talent, producer } = await pair();
    const cancelled = await booked(
      talent,
      producer,
      "Nile Ad",
      "ACCEPTED",
      upcomingShoot(),
    );
    const withdrawn = await booked(
      talent,
      producer,
      "Red Sea",
      "ISSUED",
      upcomingShoot(),
    );

    await http()
      .post(`/v1/bookings/${cancelled.booking.id}/cancel`)
      .set("Authorization", bearer(producer))
      .send({})
      .expect(200);
    await http()
      .post(`/v1/applications/${withdrawn.app.id}/withdraw`)
      .set("Authorization", bearer(talent))
      .expect(200);

    const view = async (id: string) => ({
      producer: (await producerBooking(producer, id)).body.cancelledByViewer,
      talent: (await talentBooking(talent, id)).body.cancelledByViewer,
    });
    expect(await view(cancelled.booking.id)).toEqual({
      producer: true,
      talent: false,
    });
    expect(await view(withdrawn.booking.id)).toEqual({
      producer: false,
      talent: true,
    });
    const codeOf = async (id: string) =>
      (await prisma.booking.findUniqueOrThrow({ where: { id } }))
        .cancelReasonCode;
    expect(await codeOf(cancelled.booking.id)).toBe("PRODUCER");
    expect(await codeOf(withdrawn.booking.id)).toBe("TALENT");
  });

  it("gives each application's current booking status: an offer out, accepted, cancelled by the producer, cancelled by a block, none", async () => {
    const talent = await seed.talent();
    const kept = await seed.producer("Mizan Studios");
    const blocked = await seed.producer("Delta Films");
    const offer = await booked(
      talent,
      kept,
      "Nile Ad",
      "ISSUED",
      upcomingShoot(),
    );
    const accepted = await booked(
      talent,
      kept,
      "Red Sea",
      "ACCEPTED",
      upcomingShoot(),
    );
    const calledOff = await booked(
      talent,
      kept,
      "Cairo Nights",
      "ACCEPTED",
      upcomingShoot(),
    );
    const waitingRole = await seed.project(
      kept.profileId,
      "Siwa Story",
      upcomingShoot(),
    );
    const waiting = await seed.apply(
      waitingRole.roleId,
      talent.profileId,
      "SUBMITTED",
    );
    const lost = await booked(
      talent,
      blocked,
      "Alex Summer",
      "ACCEPTED",
      upcomingShoot(),
    );

    await http()
      .post(`/v1/bookings/${calledOff.booking.id}/cancel`)
      .set("Authorization", bearer(kept))
      .send({})
      .expect(200);
    await block(talent, blocked).expect(200);

    const mine = await http()
      .get("/v1/applications/me")
      .set("Authorization", bearer(talent))
      .expect(200);
    const row = (id: string) => {
      const found = mine.body.items.find((a: { id: string }) => a.id === id);
      expect(found).toBeDefined();
      return {
        status: found.status,
        activeBookingId: found.activeBookingId,
        activeBookingStatus: found.activeBookingStatus,
      };
    };
    expect(row(offer.app.id)).toEqual({
      status: "SHORTLISTED",
      activeBookingId: offer.booking.id,
      activeBookingStatus: "ISSUED",
    });
    expect(row(accepted.app.id)).toEqual({
      status: "BOOKED",
      activeBookingId: accepted.booking.id,
      activeBookingStatus: "ACCEPTED",
    });
    expect(row(calledOff.app.id)).toEqual({
      status: "SHORTLISTED",
      activeBookingId: calledOff.booking.id,
      activeBookingStatus: "CANCELLED",
    });
    // Withdrawn by the block with its booking cancelled: activeBookingId
    // alone made this read as a live offer.
    expect(row(lost.app.id)).toEqual({
      status: "WITHDRAWN",
      activeBookingId: lost.booking.id,
      activeBookingStatus: "CANCELLED",
    });
    expect(row(waiting.id)).toEqual({
      status: "SUBMITTED",
      activeBookingId: null,
      activeBookingStatus: null,
    });

    // The producer's single read carries the same status, and still nothing
    // that says why.
    const producerRead = async (producer: BlockParty, id: string) =>
      (
        await http()
          .get(`/v1/applications/${id}`)
          .set("Authorization", bearer(producer))
          .expect(200)
      ).body;
    expect(await producerRead(kept, calledOff.app.id)).toMatchObject({
      activeBookingId: calledOff.booking.id,
      activeBookingStatus: "CANCELLED",
    });
    const theirs = await producerRead(blocked, lost.app.id);
    expect(theirs).toMatchObject({
      activeBookingId: lost.booking.id,
      activeBookingStatus: "CANCELLED",
    });
    expect(JSON.stringify(theirs)).not.toMatch(BLOCK_WORDS);
  });

  // ===========================================================================
  // Accept racing the block
  // ===========================================================================

  describe("an accept racing the block", () => {
    /** Waits until a backend query matching one of `likes` waits on a lock. */
    async function waitUntilQueued(likes: readonly string[]): Promise<void> {
      const deadline = Date.now() + QUEUE_WAIT_MS;
      while (Date.now() < deadline) {
        const [row] = await prisma.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database() AND pid <> pg_backend_pid()
            AND wait_event_type = 'Lock' AND query LIKE ANY(${[...likes]})`;
        if (row.n > 0) return;
        await sleep(POLL_MS);
      }
      throw new Error(`nothing queued on ${likes.join(" | ")}`);
    }

    // The block's lock statements (roles, then applications) and the
    // accept's (role, then application), as pg_stat_activity shows them.
    const BLOCK_LOCK = ["%FOR KEY SHARE OF r%", "%FOR UPDATE OF a%"];
    const ACCEPT_LOCK = [
      '%FROM "Role" WHERE "id" = %FOR UPDATE%',
      '%FROM "Application" WHERE "id" = %FOR UPDATE%',
    ];

    /**
     * Holds the offer's Application row, lets `first` and then `second`
     * queue behind it in that order, and lets go: Postgres grants the row to
     * the first in the queue.
     */
    async function inOrder(
      applicationId: string,
      first: {
        start: () => Promise<request.Response>;
        queued: readonly string[];
      },
      second: {
        start: () => Promise<request.Response>;
        queued: readonly string[];
      },
    ) {
      let a!: Promise<request.Response>;
      let b!: Promise<request.Response>;
      await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
        await tx.$queryRaw`
          SELECT "status" FROM "Application" WHERE "id" = ${applicationId} FOR UPDATE`;
        a = first.start();
        await waitUntilQueued(first.queued);
        b = second.start();
        await waitUntilQueued(second.queued);
      }, TX_OPTIONS);
      return Promise.all([a, b]);
    }

    async function offered() {
      const { talent, producer } = await pair();
      const offer = await booked(
        talent,
        producer,
        "Nile Ad",
        "ISSUED",
        upcomingShoot(),
      );
      const accept = () =>
        http()
          .post(`/v1/bookings/${offer.booking.id}/accept`)
          .set("Authorization", bearer(talent))
          .send({})
          .then();
      const blockNow = () => block(talent, producer).then();
      return { talent, producer, offer, accept, blockNow };
    }

    it("accept first: it lands, then the block cancels the booking", async () => {
      const w = await offered();
      const [accepted, blocked] = await inOrder(
        w.offer.app.id,
        { start: w.accept, queued: ACCEPT_LOCK },
        { start: w.blockNow, queued: BLOCK_LOCK },
      );
      expect(accepted.status).toBe(200);
      expect(blocked.status).toBe(200);
      expect(blocked.body).toMatchObject({
        declinedBookings: 0,
        cancelledBookings: 1,
      });
      expect(
        await prisma.booking.findUniqueOrThrow({
          where: { id: w.offer.booking.id },
        }),
      ).toMatchObject({ status: "CANCELLED", cancelReasonCode: "BLOCKED" });
    });

    it("block first: the offer is declined and the accept answers BOOKING_CLOSED", async () => {
      const w = await offered();
      const [blocked, accepted] = await inOrder(
        w.offer.app.id,
        { start: w.blockNow, queued: BLOCK_LOCK },
        { start: w.accept, queued: ACCEPT_LOCK },
      );
      expect(blocked.status).toBe(200);
      expect(blocked.body).toMatchObject({
        declinedBookings: 1,
        cancelledBookings: 0,
      });
      expect(accepted.status).toBe(403);
      expect(accepted.body.code).toBe("BOOKING_CLOSED");
      expect(
        await prisma.booking.findUniqueOrThrow({
          where: { id: w.offer.booking.id },
        }),
      ).toMatchObject({ status: "DECLINED" });
    });

    it("left to timing, always ends in one of those two states", async () => {
      for (let i = 0; i < 4; i += 1) {
        const w = await offered();
        const [accepted, blocked] = await Promise.all([
          w.accept(),
          w.blockNow(),
        ]);
        expect(blocked.status).toBe(200);
        const row = await prisma.booking.findUniqueOrThrow({
          where: { id: w.offer.booking.id },
        });
        if (accepted.status === 200) {
          expect(row).toMatchObject({
            status: "CANCELLED",
            cancelReasonCode: "BLOCKED",
          });
          expect(blocked.body.cancelledBookings).toBe(1);
        } else {
          expect(accepted.status).toBe(403);
          expect(accepted.body.code).toBe("BOOKING_CLOSED");
          expect(row.status).toBe("DECLINED");
          expect(blocked.body.declinedBookings).toBe(1);
        }
      }
    });
  });

  // ===========================================================================
  // The migration's backfill
  // ===========================================================================

  it("backfills only the CANCELLED rows the data proves the producer cancelled", async () => {
    const { talent, producer } = await pair();
    const make = async (
      title: string,
      opts: {
        cancelledBookingCount?: number;
        bookings: Array<Partial<Prisma.BookingUncheckedCreateInput>>;
      },
    ) => {
      const role = await seed.project(producer.profileId, title);
      const app = await prisma.application.create({
        data: {
          roleId: role.roleId,
          talentId: talent.profileId,
          status: "SHORTLISTED",
          selectedMediaIds: [],
          cancelledBookingCount: opts.cancelledBookingCount ?? 0,
        },
      });
      const ids: string[] = [];
      for (const data of opts.bookings) {
        const row = await prisma.booking.create({
          data: {
            applicationId: app.id,
            roleId: role.roleId,
            talentId: talent.profileId,
            producerId: producer.profileId,
            status: "CANCELLED",
            agreedPayStatus: "PAID",
            agreedPayAmountEgp: 5000,
            cancelledAt: new Date(),
            ...data,
          },
        });
        ids.push(row.id);
      }
      return ids;
    };

    const [withReason] = await make("Reason", {
      bookings: [{ cancellationReason: "Shoot moved" }],
    });
    const [afterAccept] = await make("Accepted", {
      bookings: [{ acceptedAt: new Date() }],
    });
    const [counted] = await make("Counted", {
      cancelledBookingCount: 1,
      bookings: [{}],
    });
    const [uncounted] = await make("Uncounted", { bookings: [{}] });
    const mixed = await make("Mixed", {
      cancelledBookingCount: 1,
      bookings: [{}, {}],
    });
    const [blocked] = await make("Blocked", {
      bookings: [{ cancelReasonCode: "BLOCKED", acceptedAt: new Date() }],
    });
    const [declined] = await make("Declined", {
      bookings: [{ status: "DECLINED", cancelledAt: null }],
    });

    // The rows as they were before the migration: no actor recorded.
    const all = [
      withReason,
      afterAccept,
      counted,
      uncounted,
      ...mixed,
      declined,
    ];
    await prisma.booking.updateMany({
      where: { id: { in: all } },
      data: { cancelReasonCode: null },
    });

    const sql = readFileSync(
      join(
        __dirname,
        "../../prisma/migrations/20261218130000_booking_block_rules/migration.sql",
      ),
      "utf8",
    );
    // The booking backfill's statements, up to the admin block row's
    // section, comments dropped first (they hold ";").
    const statements = sql
      .slice(sql.indexOf("-- Backfill"), sql.indexOf("-- The admin block row"))
      .split("\n")
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n")
      .split(";")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    expect(statements).toHaveLength(2);
    for (const statement of statements) {
      await prisma.$executeRawUnsafe(statement);
    }

    const code = async (id: string) =>
      (await prisma.booking.findUniqueOrThrow({ where: { id } }))
        .cancelReasonCode;
    expect({
      withReason: await code(withReason),
      afterAccept: await code(afterAccept),
      counted: await code(counted),
      uncounted: await code(uncounted),
      mixed0: await code(mixed[0]),
      mixed1: await code(mixed[1]),
      blocked: await code(blocked),
      declined: await code(declined),
    }).toEqual({
      withReason: "PRODUCER",
      afterAccept: "PRODUCER",
      counted: "PRODUCER",
      uncounted: null,
      mixed0: null,
      mixed1: null,
      blocked: "BLOCKED",
      declined: null,
    });
  });
});
