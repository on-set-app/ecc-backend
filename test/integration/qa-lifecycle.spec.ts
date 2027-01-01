import request from "supertest";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { MessagingListener } from "../../src/modules/messaging/messaging.listener";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// QA 2026-11-02 — lifecycle slice.
// -----------------------------------------------------------------------------
//   - SYSTEM lines render for the viewer (side + locale); the actor's own
//     line never counts as unread for them; unread respects the read mark.
//   - Blocks stop messaging in both directions.
//   - Account deletion holds (producer and talent) and its refresh code.
// Rows are seeded straight through Prisma; the flows under test go through
// HTTP so guards, listeners and the raw unread query all run for real.
// =============================================================================

const PHONES = {
  producer: "+201077800001",
  talent: "+201077800002",
};

interface World {
  producerUserId: string;
  producerId: string;
  producerToken: string;
  producerRefresh: string;
  talentUserId: string;
  talentId: string;
  talentToken: string;
  talentRefresh: string;
  projectId: string;
  roleId: string;
  applicationId: string;
}

describe("integration — QA lifecycle slice", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let redis: RedisService;
  let tokens: TokenService;

  const server = () => ctx.app.getHttpServer();

  /** Listeners run after the response; poll until the condition holds. */
  async function eventually<T>(
    probe: () => Promise<T>,
    done: (value: T) => boolean,
    timeoutMs = 5_000,
  ): Promise<T> {
    const start = Date.now();
    for (;;) {
      const value = await probe();
      if (done(value)) return value;
      if (Date.now() - start > timeoutMs) return value;
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  async function cleanup(): Promise<void> {
    await prisma.message.deleteMany();
    await prisma.thread.deleteMany();
    await prisma.booking.deleteMany();
    await prisma.application.deleteMany();
    await prisma.role.deleteMany();
    await prisma.project.deleteMany();
    await prisma.notification.deleteMany();
    await prisma.producerProfile.deleteMany();
    await prisma.talentProfile.deleteMany();
    await prisma.refreshToken.deleteMany();
    await prisma.auditLog.deleteMany();
    await prisma.user.deleteMany();
  }

  async function seed(): Promise<World> {
    const producerUser = await prisma.user.create({
      data: {
        phone: PHONES.producer,
        role: "PRODUCER",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    const producer = await prisma.producerProfile.create({
      data: {
        userId: producerUser.id,
        companyName: "Mizan Studios",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified: true,
      },
    });
    const talentUser = await prisma.user.create({
      data: {
        phone: PHONES.talent,
        role: "TALENT",
        roleConfirmedAt: new Date(),
        locale: "ar",
      },
    });
    const talent = await prisma.talentProfile.create({
      data: {
        userId: talentUser.id,
        displayName: "Sara Test",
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
    const project = await prisma.project.create({
      data: {
        producerId: producer.id,
        title: "Cairo Nights",
        type: "FILM",
        description: "A long enough description to satisfy the schema.",
        city: "Cairo",
        governorate: "Cairo",
        status: "PUBLISHED",
        shootStart: new Date("2027-04-15T00:00:00.000Z"),
        shootEnd: new Date("2027-04-30T00:00:00.000Z"),
      },
    });
    const role = await prisma.role.create({
      data: {
        projectId: project.id,
        title: "Lead",
        category: "ACTOR",
        requiredSkills: [],
        dialects: [],
        payStatus: "PAID",
        payAmountEgp: 5000,
        description: "A meaty lead role with several primary scenes.",
      },
    });
    const application = await prisma.application.create({
      data: { roleId: role.id, talentId: talent.id, selectedMediaIds: [] },
    });
    const producerPair = await tokens.issuePair({
      userId: producerUser.id,
      role: "PRODUCER",
    });
    const talentPair = await tokens.issuePair({
      userId: talentUser.id,
      role: "TALENT",
    });
    return {
      producerUserId: producerUser.id,
      producerId: producer.id,
      producerToken: producerPair.accessToken,
      producerRefresh: producerPair.refreshToken,
      talentUserId: talentUser.id,
      talentId: talent.id,
      talentToken: talentPair.accessToken,
      talentRefresh: talentPair.refreshToken,
      projectId: project.id,
      roleId: role.id,
      applicationId: application.id,
    };
  }

  async function shortlist(w: World): Promise<string> {
    await request(server())
      .post(`/v1/applications/${w.applicationId}/shortlist`)
      .set("Authorization", `Bearer ${w.producerToken}`)
      .expect((res) => {
        if (res.status >= 300) throw new Error(`shortlist ${res.status}`);
      });
    const thread = await eventually(
      () =>
        prisma.thread.findUnique({
          where: { applicationId: w.applicationId },
          include: { messages: true },
        }),
      (t) => t !== null && t.messages.length > 0,
    );
    if (!thread) throw new Error("thread was never created");
    return thread.id;
  }

  async function inbox(token: string) {
    const res = await request(server())
      .get("/v1/threads/me")
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    return res.body as {
      items: Array<{
        id: string;
        state: string;
        unreadCount: number;
        lastMessageBody: string | null;
      }>;
      totalUnreadCount: number;
    };
  }

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    redis = ctx.app.get(RedisService);
    tokens = ctx.app.get(TokenService);
  });

  afterAll(async () => {
    await cleanup();
    await ctx.close();
  });

  beforeEach(async () => {
    await redis.getClient().flushdb();
    await cleanup();
  });

  // ===========================================================================
  // SYSTEM lines + unread
  // ===========================================================================

  it("renders the shortlist line for each side, and only the recipient sees it unread", async () => {
    const w = await seed();
    const threadId = await shortlist(w);

    const producerInbox = await inbox(w.producerToken);
    expect(producerInbox.items[0]?.id).toBe(threadId);
    // English, producer-addressed, and not unread for the actor.
    expect(producerInbox.items[0]?.lastMessageBody).toBe(
      "You shortlisted Sara Test for Lead. Send a message to get started.",
    );
    expect(producerInbox.items[0]?.unreadCount).toBe(0);
    expect(producerInbox.totalUnreadCount).toBe(0);

    const talentInbox = await inbox(w.talentToken);
    expect(talentInbox.items[0]?.lastMessageBody).toContain(
      "في قائمة الترشيحات لدور Lead",
    );
    expect(talentInbox.items[0]?.lastMessageBody).not.toContain("/");
    expect(talentInbox.items[0]?.unreadCount).toBe(1);
    expect(talentInbox.totalUnreadCount).toBe(1);

    // The talent switches to English: the same row re-renders.
    await request(server())
      .patch("/v1/me/locale")
      .set("Authorization", `Bearer ${w.talentToken}`)
      .send({ locale: "en" })
      .expect(200);
    const messages = await request(server())
      .get(`/v1/threads/${threadId}/messages`)
      .set("Authorization", `Bearer ${w.talentToken}`)
      .expect(200);
    expect(messages.body.items[0].body).toBe(
      "Mizan Studios shortlisted you for Lead. Send a message to introduce yourself.",
    );

    // Reading clears the row and the badge (the read mark is honoured).
    await request(server())
      .post(`/v1/threads/${threadId}/read`)
      .set("Authorization", `Bearer ${w.talentToken}`)
      .expect((res) => {
        if (res.status >= 300) throw new Error(`read ${res.status}`);
      });
    const after = await inbox(w.talentToken);
    expect(after.items[0]?.unreadCount).toBe(0);
    expect(after.totalUnreadCount).toBe(0);
  });

  it("answers 422 MESSAGE_ONLY_CONTACT for a contact-only message", async () => {
    const w = await seed();
    const threadId = await shortlist(w);
    const res = await request(server())
      .post(`/v1/threads/${threadId}/messages`)
      .set("Authorization", `Bearer ${w.talentToken}`)
      .send({ body: "01012345678" })
      .expect(422);
    expect(res.body.code).toBe("MESSAGE_ONLY_CONTACT");
  });

  // ===========================================================================
  // Blocks
  // ===========================================================================

  it("a block stops messaging in both directions and shows the thread closed", async () => {
    const w = await seed();
    const threadId = await shortlist(w);

    await request(server())
      .post("/v1/talents/me/block")
      .set("Authorization", `Bearer ${w.talentToken}`)
      .send({ producerId: w.producerId })
      .expect((res) => {
        if (res.status >= 300) throw new Error(`block ${res.status}`);
      });

    // Round 4 simplification 02: only the talent is told why; the producer
    // gets the answer any closed thread gives.
    for (const [token, status, code] of [
      [w.producerToken, 409, "THREAD_CLOSED"],
      [w.talentToken, 403, "THREAD_BLOCKED"],
    ] as const) {
      const res = await request(server())
        .post(`/v1/threads/${threadId}/messages`)
        .set("Authorization", `Bearer ${token}`)
        .send({ body: "hello" })
        .expect(status);
      expect(res.body.code).toBe(code);
    }
    const view = await request(server())
      .get(`/v1/threads/${threadId}`)
      .set("Authorization", `Bearer ${w.producerToken}`)
      .expect(200);
    expect(view.body.state).toBe("CLOSED");
  });

  // Round 4 simplification 02 (replacing QA 2026-11-02 N-3, which reopened
  // them): closed threads stay closed after an unblock. The block cancelled
  // the upcoming ACCEPTED booking and closed its thread; the unblock changes
  // neither.
  it("an unblock leaves the thread the block closed, closed", async () => {
    const w = await seed();
    const threadId = await shortlist(w);
    const auth = `Bearer ${w.talentToken}`;
    await prisma.application.update({
      where: { id: w.applicationId },
      data: { status: "BOOKED" },
    });
    const booking = await prisma.booking.create({
      data: {
        applicationId: w.applicationId,
        roleId: w.roleId,
        talentId: w.talentId,
        producerId: w.producerId,
        status: "ACCEPTED",
        agreedPayStatus: "PAID",
        agreedPayAmountEgp: 5000,
        acceptedAt: new Date(),
      },
    });
    await prisma.thread.update({
      where: { id: threadId },
      data: { conversationStatus: "CONFIRMED" },
    });

    await request(server())
      .post("/v1/talents/me/block")
      .set("Authorization", auth)
      .send({ producerId: w.producerId })
      .expect((res) => {
        if (res.status >= 300) throw new Error(`block ${res.status}`);
      });
    await eventually(
      () => prisma.thread.findUniqueOrThrow({ where: { id: threadId } }),
      (t) => t.closedAt !== null,
    );

    await request(server())
      .delete(`/v1/talents/me/block/${w.producerId}`)
      .set("Authorization", auth)
      .expect((res) => {
        if (res.status >= 300) throw new Error(`unblock ${res.status}`);
      });
    await new Promise((r) => setTimeout(r, 300));
    const thread = await prisma.thread.findUniqueOrThrow({
      where: { id: threadId },
    });
    expect(thread.closedAt).not.toBeNull();
    expect(thread.conversationStatus).toBe("ARCHIVED");
    expect(
      await prisma.booking.findUniqueOrThrow({ where: { id: booking.id } }),
    ).toMatchObject({ status: "CANCELLED", cancelReasonCode: "BLOCKED" });

    const res = await request(server())
      .post(`/v1/threads/${threadId}/messages`)
      .set("Authorization", `Bearer ${w.producerToken}`)
      .send({ body: "hello again" })
      .expect(409);
    expect(res.body.code).toBe("THREAD_CLOSED");
  });

  it("an unblock leaves a thread for a withdrawn application closed", async () => {
    const w = await seed();
    const threadId = await shortlist(w);
    const auth = `Bearer ${w.talentToken}`;
    await request(server())
      .post("/v1/talents/me/block")
      .set("Authorization", auth)
      .send({ producerId: w.producerId });
    await prisma.application.update({
      where: { id: w.applicationId },
      data: { status: "WITHDRAWN" },
    });
    await request(server())
      .delete(`/v1/talents/me/block/${w.producerId}`)
      .set("Authorization", auth);
    await new Promise((r) => setTimeout(r, 300));
    const thread = await prisma.thread.findUniqueOrThrow({
      where: { id: threadId },
    });
    expect(thread.closedAt).not.toBeNull();
  });

  // QA 2026-11-02 (N-5): parallel blocks used to overwrite each other.
  it("parallel blocks and unblocks never lose an update", async () => {
    const w = await seed();
    const others = await Promise.all(
      [1, 2, 3, 4, 5].map(async (i) => {
        const user = await prisma.user.create({
          data: {
            phone: `+20107780010${i}`,
            role: "PRODUCER",
            roleConfirmedAt: new Date(),
          },
        });
        const p = await prisma.producerProfile.create({
          data: {
            userId: user.id,
            companyName: `Studio ${i}`,
            companyType: "PRODUCTION_HOUSE",
            city: "Cairo",
            governorate: "Cairo",
          },
        });
        return p.id;
      }),
    );
    const auth = `Bearer ${w.talentToken}`;
    const block = (producerId: string) =>
      request(server())
        .post("/v1/talents/me/block")
        .set("Authorization", auth)
        .send({ producerId });

    // The same producer twice in the batch: the dedupe guard holds.
    await Promise.all([...others, others[0], w.producerId].map(block));
    let row = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: w.talentId },
    });
    expect([...row.blockedProducers].sort()).toEqual(
      [...others, w.producerId].sort(),
    );

    await Promise.all(
      others.map((id) =>
        request(server())
          .delete(`/v1/talents/me/block/${id}`)
          .set("Authorization", auth),
      ),
    );
    row = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: w.talentId },
    });
    expect(row.blockedProducers).toEqual([w.producerId]);
  });

  // ===========================================================================
  // Account deletion
  // ===========================================================================

  async function secondTalentWithAcceptedBooking(w: World): Promise<string> {
    const user = await prisma.user.create({
      data: {
        phone: "+201077800003",
        role: "TALENT",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    const talent = await prisma.talentProfile.create({
      data: {
        userId: user.id,
        displayName: "Omar Test",
        dob: new Date("1990-01-01T00:00:00.000Z"),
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
    const app = await prisma.application.create({
      data: {
        roleId: w.roleId,
        talentId: talent.id,
        selectedMediaIds: [],
        status: "BOOKED",
      },
    });
    await prisma.thread.create({
      data: {
        applicationId: app.id,
        talentId: talent.id,
        producerId: w.producerId,
        conversationStatus: "CONFIRMED",
      },
    });
    const booking = await prisma.booking.create({
      data: {
        applicationId: app.id,
        roleId: w.roleId,
        talentId: talent.id,
        producerId: w.producerId,
        status: "ACCEPTED",
        agreedPayStatus: "PAID",
        acceptedAt: new Date(),
      },
    });
    return booking.id;
  }

  async function issuedBooking(w: World): Promise<string> {
    await prisma.application.update({
      where: { id: w.applicationId },
      data: { status: "SHORTLISTED" },
    });
    const booking = await prisma.booking.create({
      data: {
        applicationId: w.applicationId,
        roleId: w.roleId,
        talentId: w.talentId,
        producerId: w.producerId,
        status: "ISSUED",
        agreedPayStatus: "PAID",
      },
    });
    return booking.id;
  }

  // Update 5: deleting puts the account's open work on hold instead of
  // winding it down; its offers and applications are released at day 7 and
  // the rest of the wind-down runs at the erase (day 30).
  // account-deletion.spec.ts covers the release, restore and erase.
  it("deleting a producer holds their calls and offers and flags confirmed bookings, without telling anyone yet", async () => {
    const w = await seed();
    const threadId = await shortlist(w);
    const issuedId = await issuedBooking(w);
    const acceptedId = await secondTalentWithAcceptedBooking(w);
    await prisma.notification.deleteMany();

    await request(server())
      .delete("/v1/me")
      .set("Authorization", `Bearer ${w.producerToken}`)
      .expect(204);
    const { deletedAt } = await prisma.user.findUniqueOrThrow({
      where: { id: w.producerUserId },
    });

    const project = await prisma.project.findUniqueOrThrow({
      where: { id: w.projectId },
      include: { roles: true },
    });
    expect(project.status).toBe("CLOSED");
    expect(project.heldFromStatus).toBe("PUBLISHED");
    expect(project.roles.every((r) => r.closedAt !== null)).toBe(true);

    const issued = await prisma.booking.findUniqueOrThrow({
      where: { id: issuedId },
    });
    expect(issued.status).toBe("ISSUED");
    expect(issued.heldAt).toEqual(deletedAt);

    const accepted = await prisma.booking.findUniqueOrThrow({
      where: { id: acceptedId },
      include: { attention: true },
    });
    expect(accepted.status).toBe("ACCEPTED");
    expect(accepted.attention?.reason).toBe("ACCOUNT_DELETED");

    const openThreads = await prisma.thread.count({
      where: { producerId: w.producerId, closedAt: null },
    });
    expect(openThreads).toBe(0);
    const thread = await prisma.thread.findUniqueOrThrow({
      where: { id: threadId },
    });
    expect(thread.conversationStatus).toBe("ARCHIVED");
    expect(thread.heldFromStatus).not.toBeNull();

    await new Promise((r) => setTimeout(r, 300));
    expect(
      await prisma.notification.count({
        where: { userId: w.talentUserId, type: "BOOKING_CANCELLED" },
      }),
    ).toBe(0);
  });

  it("deleting a talent holds applications and offers and closes threads, without telling anyone yet", async () => {
    const w = await seed();
    await shortlist(w);
    const issuedId = await issuedBooking(w);
    await prisma.notification.deleteMany();

    await request(server())
      .delete("/v1/me")
      .set("Authorization", `Bearer ${w.talentToken}`)
      .expect(204);
    const { deletedAt } = await prisma.user.findUniqueOrThrow({
      where: { id: w.talentUserId },
    });

    const app = await prisma.application.findUniqueOrThrow({
      where: { id: w.applicationId },
    });
    expect(app.status).toBe("SHORTLISTED");
    expect(app.heldAt).toEqual(deletedAt);
    const issued = await prisma.booking.findUniqueOrThrow({
      where: { id: issuedId },
    });
    expect(issued.status).toBe("ISSUED");
    expect(issued.heldAt).toEqual(deletedAt);
    const open = await prisma.thread.count({
      where: { talentId: w.talentId, closedAt: null },
    });
    expect(open).toBe(0);

    await new Promise((r) => setTimeout(r, 300));
    expect(
      await prisma.notification.count({
        where: { userId: w.producerUserId, type: "APPLICATION_WITHDRAWN" },
      }),
    ).toBe(0);
  });

  it("a suspended account cannot delete itself", async () => {
    const w = await seed();
    await prisma.user.update({
      where: { id: w.talentUserId },
      data: { suspendedAt: new Date(), suspensionReason: "spam" },
    });
    const res = await request(server())
      .delete("/v1/me")
      .set("Authorization", `Bearer ${w.talentToken}`)
      .expect(403);
    expect(res.body.code).toBe("ACCOUNT_SUSPENDED");
    const user = await prisma.user.findUniqueOrThrow({
      where: { id: w.talentUserId },
    });
    expect(user.deletedAt).toBeNull();
  });

  it("a deleted account's refresh token answers ACCOUNT_LOCKED, not REFRESH_TOKEN_REUSED", async () => {
    const w = await seed();
    await request(server())
      .delete("/v1/me")
      .set("Authorization", `Bearer ${w.talentToken}`)
      .expect(204);
    const res = await request(server())
      .post("/v1/auth/refresh")
      .send({ refreshToken: w.talentRefresh });
    expect(res.body.code).toBe("ACCOUNT_LOCKED");
  });

  // ===========================================================================
  // Thread status follows booking state
  // ===========================================================================

  it("cancel-after-accept then an immediate re-offer leaves the thread open, and accepting it confirms", async () => {
    const w = await seed();
    const threadId = await shortlist(w);
    const auth = (t: string) => `Bearer ${t}`;
    const threadStatus = () =>
      prisma.thread.findUniqueOrThrow({ where: { id: threadId } });

    const first = await request(server())
      .post(`/v1/applications/${w.applicationId}/book`)
      .set("Authorization", auth(w.producerToken))
      .send({});
    expect(first.status).toBeLessThan(300);
    await request(server())
      .post(`/v1/bookings/${first.body.id}/accept`)
      .set("Authorization", auth(w.talentToken))
      .expect((res) => {
        if (res.status >= 300) throw new Error(`accept ${res.status}`);
      });
    await eventually(threadStatus, (t) => t.conversationStatus === "CONFIRMED");

    // Cancel and re-offer back to back: the two listeners race.
    await request(server())
      .post(`/v1/bookings/${first.body.id}/cancel`)
      .set("Authorization", auth(w.producerToken))
      .send({})
      .expect((res) => {
        if (res.status >= 300) throw new Error(`cancel ${res.status}`);
      });
    const second = await request(server())
      .post(`/v1/applications/${w.applicationId}/book`)
      .set("Authorization", auth(w.producerToken))
      .send({});
    expect(second.status).toBeLessThan(300);

    const settled = await eventually(
      threadStatus,
      (t) => t.conversationStatus === "PENDING" && t.closedAt === null,
    );
    expect(settled.conversationStatus).toBe("PENDING");
    expect(settled.closedAt).toBeNull();

    await request(server())
      .post(`/v1/bookings/${second.body.id}/accept`)
      .set("Authorization", auth(w.talentToken))
      .expect((res) => {
        if (res.status >= 300) throw new Error(`accept2 ${res.status}`);
      });
    const confirmed = await eventually(
      threadStatus,
      (t) => t.conversationStatus === "CONFIRMED",
    );
    expect(confirmed.closedAt).toBeNull();
    await request(server())
      .post(`/v1/threads/${threadId}/messages`)
      .set("Authorization", auth(w.talentToken))
      .send({ body: "see you on set" })
      .expect(201);
  });

  it("the talent's own list carries the current booking and its status, as the single read does", async () => {
    const w = await seed();
    await shortlist(w);
    const auth = (t: string) => `Bearer ${t}`;
    // The app's application screen opens the offer or booking from this list
    // (there is no talent-side GET /applications/:id).
    const listed = async () => {
      const res = await request(server())
        .get("/v1/applications/me")
        .set("Authorization", auth(w.talentToken))
        .expect(200);
      const row = res.body.items.find(
        (a: { id: string }) => a.id === w.applicationId,
      );
      expect(row).toBeDefined();
      return { id: row.activeBookingId, status: row.activeBookingStatus } as {
        id: string | null;
        status: string | null;
      };
    };
    const book = async () => {
      const res = await request(server())
        .post(`/v1/applications/${w.applicationId}/book`)
        .set("Authorization", auth(w.producerToken))
        .send({});
      expect(res.status).toBeLessThan(300);
      return res.body.id as string;
    };

    expect(await listed()).toEqual({ id: null, status: null });

    const first = await book();
    expect(await listed()).toEqual({ id: first, status: "ISSUED" });

    // A declined offer is decoupled: no current booking until a new one.
    await request(server())
      .post(`/v1/bookings/${first}/decline`)
      .set("Authorization", auth(w.talentToken))
      .send({})
      .expect((res) => {
        if (res.status >= 300) throw new Error(`decline ${res.status}`);
      });
    expect(await listed()).toEqual({ id: null, status: null });

    const second = await book();
    expect(await listed()).toEqual({ id: second, status: "ISSUED" });
    await request(server())
      .post(`/v1/bookings/${second}/accept`)
      .set("Authorization", auth(w.talentToken))
      .expect((res) => {
        if (res.status >= 300) throw new Error(`accept ${res.status}`);
      });
    expect(await listed()).toEqual({ id: second, status: "ACCEPTED" });

    // After the shoot: still there, so the talent can answer "paid on time"
    // and review from the application.
    await prisma.booking.update({
      where: { id: second },
      data: { status: "COMPLETED", completedAt: new Date() },
    });
    expect(await listed()).toEqual({ id: second, status: "COMPLETED" });
  });

  it("converges on the booking state when the events arrive out of order", async () => {
    const w = await seed();
    const threadId = await shortlist(w);
    await prisma.application.update({
      where: { id: w.applicationId },
      data: { status: "SHORTLISTED" },
    });
    // Committed state: an accepted booking was cancelled, then re-offered.
    const cancelled = await prisma.booking.create({
      data: {
        applicationId: w.applicationId,
        roleId: w.roleId,
        talentId: w.talentId,
        producerId: w.producerId,
        status: "CANCELLED",
        agreedPayStatus: "PAID",
        acceptedAt: new Date(Date.now() - 60_000),
        cancelledAt: new Date(Date.now() - 30_000),
        issuedAt: new Date(Date.now() - 120_000),
      },
    });
    const reissued = await prisma.booking.create({
      data: {
        applicationId: w.applicationId,
        roleId: w.roleId,
        talentId: w.talentId,
        producerId: w.producerId,
        status: "ISSUED",
        agreedPayStatus: "PAID",
      },
    });
    await prisma.thread.update({
      where: { id: threadId },
      data: { conversationStatus: "CONFIRMED" },
    });
    const base = {
      applicationId: w.applicationId,
      roleId: w.roleId,
      talentId: w.talentId,
      producerId: w.producerId,
      recipientUserId: w.talentUserId,
      roleTitle: "Lead",
      projectTitle: "Cairo Nights",
      producerCompanyName: "Mizan Studios",
      talentDisplayName: "Sara Test",
    };
    const listener = ctx.app.get(MessagingListener);
    // The re-offer's listener runs BEFORE the cancellation's.
    await listener.onBookingIssued({ ...base, bookingId: reissued.id });
    await listener.onBookingCancelled({ ...base, bookingId: cancelled.id });

    const thread = await prisma.thread.findUniqueOrThrow({
      where: { id: threadId },
    });
    expect(thread.conversationStatus).toBe("PENDING");
    expect(thread.closedAt).toBeNull();
  });

  it("revoking a session family stops its access tokens immediately", async () => {
    const w = await seed();
    const rotated = await request(server())
      .post("/v1/auth/refresh")
      .send({ refreshToken: w.talentRefresh })
      .expect(200);
    const fresh = `Bearer ${rotated.body.accessToken as string}`;
    await request(server())
      .get("/v1/notifications/me/unread-count")
      .set("Authorization", fresh)
      .expect(200);

    // Replaying the already-rotated token is reuse: the family is revoked…
    await request(server())
      .post("/v1/auth/refresh")
      .send({ refreshToken: w.talentRefresh })
      .expect(401);
    // …and so is the access token that family minted, before it expires.
    await request(server())
      .get("/v1/notifications/me/unread-count")
      .set("Authorization", fresh)
      .expect(401);
  });
});
