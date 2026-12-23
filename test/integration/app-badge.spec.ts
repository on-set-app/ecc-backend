import { EventEmitter2 } from "@nestjs/event-emitter";
import { Expo, type ExpoPushMessage } from "expo-server-sdk";
import request from "supertest";

import { Events, type ProjectDatesChangedPayload } from "@shared";

import { emitSettled } from "../../src/common/events/emit-settled";
import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { MessagingService } from "../../src/modules/messaging/messaging.service";
import { NotificationListener } from "../../src/modules/notification/notification.listener";
import { NotificationService } from "../../src/modules/notification/notification.service";
import { BadgeRepository } from "../../src/modules/push/badge.repository";
import { DeviceTokenRepository } from "../../src/modules/push/device-token.repository";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// Round 4 C1 — the app-icon badge.
// -----------------------------------------------------------------------------
//   badge = unread bell rows except MESSAGE_RECEIVED
//         + open threads with at least one unread USER message from the
//           other person
//
//   - GET /v1/notifications/me/unread-count returns { unreadCount, badge }.
//   - A chat message writes a MESSAGE_RECEIVED bell row AND makes the thread
//     unread; the badge counts it once (by thread), and reading the thread
//     lowers it.
//   - One event counts once. Shortlist and booking events write a bell row
//     AND a SYSTEM line in the thread; the badge counts the bell row
//     only (owner decision, round 4). The Messages tab still shows the
//     SYSTEM line as unread — its counts are unchanged.
//   - Every push carries its recipient's badge, counted after the row the
//     push is about was written; a multi-recipient event counts badges for
//     everyone in one grouped call.
// Expo is the integration stub (test/helpers/expo-server-sdk.stub.ts); the
// messages it is handed are captured with a spy.
// =============================================================================

const PHONES = {
  producer: "+201077900001",
  talentA: "+201077900002",
  talentB: "+201077900003",
};

const TOKENS = {
  producer: "ExponentPushToken[c1-producer]",
  talentA: "ExponentPushToken[c1-talent-a]",
  talentB: "ExponentPushToken[c1-talent-b]",
};

interface Party {
  userId: string;
  profileId: string;
  token: string;
}

interface World {
  producer: Party;
  talentA: Party;
  talentB: Party;
  projectId: string;
  threadA: string;
  threadB: string;
  applicationA: string;
  applicationB: string;
}

describe("integration — app-icon badge (round 4 C1)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let tokens: TokenService;
  let badges: BadgeRepository;
  let notifications: NotificationService;

  const server = () => ctx.app.getHttpServer();

  async function cleanup(): Promise<void> {
    await prisma.message.deleteMany();
    await prisma.thread.deleteMany();
    await prisma.application.deleteMany();
    await prisma.role.deleteMany();
    await prisma.project.deleteMany();
    await prisma.notification.deleteMany();
    await prisma.deviceToken.deleteMany();
    await prisma.producerProfile.deleteMany();
    await prisma.talentProfile.deleteMany();
    await prisma.refreshToken.deleteMany();
    await prisma.auditLog.deleteMany();
    await prisma.user.deleteMany();
  }

  async function seedTalent(phone: string, name: string): Promise<Party> {
    const user = await prisma.user.create({
      data: {
        phone,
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

  async function seed(): Promise<World> {
    const producerUser = await prisma.user.create({
      data: {
        phone: PHONES.producer,
        role: "PRODUCER",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    const producerProfile = await prisma.producerProfile.create({
      data: {
        userId: producerUser.id,
        companyName: "Mizan Studios",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified: true,
      },
    });
    const producerPair = await tokens.issuePair({
      userId: producerUser.id,
      role: "PRODUCER",
    });
    const producer: Party = {
      userId: producerUser.id,
      profileId: producerProfile.id,
      token: producerPair.accessToken,
    };
    const talentA = await seedTalent(PHONES.talentA, "Sara Test");
    const talentB = await seedTalent(PHONES.talentB, "Mona Test");
    const project = await prisma.project.create({
      data: {
        producerId: producer.profileId,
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
    const [threadA, applicationA] = await seedThread(
      role.id,
      talentA,
      producer,
    );
    const [threadB, applicationB] = await seedThread(
      role.id,
      talentB,
      producer,
    );
    return {
      producer,
      talentA,
      talentB,
      projectId: project.id,
      threadA,
      threadB,
      applicationA,
      applicationB,
    };
  }

  async function seedThread(
    roleId: string,
    talent: Party,
    producer: Party,
  ): Promise<[string, string]> {
    const application = await prisma.application.create({
      data: { roleId, talentId: talent.profileId, selectedMediaIds: [] },
    });
    const thread = await prisma.thread.create({
      data: {
        applicationId: application.id,
        talentId: talent.profileId,
        producerId: producer.profileId,
      },
    });
    return [thread.id, application.id];
  }

  async function unreadCount(token: string) {
    const res = await request(server())
      .get("/v1/notifications/me/unread-count")
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    return res.body as { unreadCount: number; badge: number };
  }

  async function sendMessage(token: string, threadId: string, body: string) {
    await request(server())
      .post(`/v1/threads/${threadId}/messages`)
      .set("Authorization", `Bearer ${token}`)
      .send({ body })
      .expect(201);
  }

  async function readThread(token: string, threadId: string) {
    await request(server())
      .post(`/v1/threads/${threadId}/read`)
      .set("Authorization", `Bearer ${token}`)
      .send({})
      .expect(200);
  }

  async function registerDevice(party: Party, pushToken: string) {
    await request(server())
      .post("/v1/me/devices")
      .set("Authorization", `Bearer ${party.token}`)
      .send({ token: pushToken, platform: "IOS" })
      .expect(200);
  }

  /** A non-message bell row, written through the real write path. */
  async function bellRow(userId: string, subjectId: string) {
    await notifications.record({
      userId,
      type: "APPLICATION_WITHDRAWN",
      priority: "STANDARD",
      title: "Withdrawn",
      body: "A talent withdrew.",
      subjectType: "application",
      subjectId,
    });
  }

  /** An application for `talent` on a fresh role, with no thread yet. */
  async function applicationWithoutThread(
    w: World,
    talent: Party,
  ): Promise<string> {
    const role = await prisma.role.create({
      data: {
        projectId: w.projectId,
        title: "Supporting",
        category: "ACTOR",
        requiredSkills: [],
        dialects: [],
        payStatus: "PAID",
        payAmountEgp: 3000,
        description: "A supporting part with a few strong scenes.",
      },
    });
    const application = await prisma.application.create({
      data: {
        roleId: role.id,
        talentId: talent.profileId,
        selectedMediaIds: [],
      },
    });
    return application.id;
  }

  /**
   * Forces the worst interleaving of the two concurrent listeners, without
   * timing: the messaging side effect starts only once the notification
   * listener's handler has returned. A push sent from inside that handler
   * would always miss the thread change; a push deferred until the event
   * settles always includes it.
   */
  function messagingWaitsForNotifier(
    notifierMethod: "onShortlisted" | "onApplicationRejected",
    messagingMethod: "ensureThreadForApplication" | "closeThreadForApplication",
  ): void {
    const notifier = ctx.app.get(NotificationListener);
    const messaging = ctx.app.get(MessagingService);
    let notified!: () => void;
    const done = new Promise<void>((resolve) => (notified = resolve));
    const notify = notifier[notifierMethod].bind(notifier) as (
      p: unknown,
    ) => Promise<void>;
    jest.spyOn(notifier, notifierMethod).mockImplementation((async (
      payload: unknown,
    ) => {
      try {
        await notify(payload);
      } finally {
        notified();
      }
    }) as never);
    const sideEffect = messaging[messagingMethod].bind(messaging) as (
      ...args: unknown[]
    ) => Promise<unknown>;
    jest.spyOn(messaging, messagingMethod).mockImplementation((async (
      ...args: unknown[]
    ) => {
      await done;
      return sideEffect(...args);
    }) as never);
  }

  /** Every message handed to Expo during this test. */
  function capturePushes(): ExpoPushMessage[] {
    const sent: ExpoPushMessage[] = [];
    const original = Expo.prototype.sendPushNotificationsAsync;
    jest
      .spyOn(Expo.prototype, "sendPushNotificationsAsync")
      .mockImplementation(function (this: Expo, messages: ExpoPushMessage[]) {
        sent.push(...messages);
        return original.call(this, messages);
      });
    return sent;
  }

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    tokens = ctx.app.get(TokenService);
    badges = ctx.app.get(BadgeRepository);
    notifications = ctx.app.get(NotificationService);
  });

  afterAll(async () => {
    await cleanup();
    await ctx.close();
  });

  beforeEach(async () => {
    await cleanup();
  });

  // ===========================================================================
  // GET /v1/notifications/me/unread-count
  // ===========================================================================

  it("returns the bell count plus a zero badge for a quiet account", async () => {
    const w = await seed();

    const body = await unreadCount(w.producer.token);

    expect(body).toEqual({ unreadCount: 0, badge: 0 });
  });

  it("counts a chat once — by thread — though it also wrote bell rows", async () => {
    const w = await seed();
    await bellRow(w.producer.userId, w.applicationB);

    await sendMessage(w.talentA.token, w.threadA, "Hello, are we on for May?");
    await sendMessage(
      w.talentA.token,
      w.threadA,
      "I can bring my own wardrobe",
    );

    const messageRows = await prisma.notification.count({
      where: { userId: w.producer.userId, type: "MESSAGE_RECEIVED" },
    });
    expect(messageRows).toBe(2);
    // Bell: 2 message rows + 1 other. Badge: 1 other + 1 unread thread.
    expect(await unreadCount(w.producer.token)).toEqual({
      unreadCount: 3,
      badge: 2,
    });
  });

  it("drops the thread from the badge as soon as it is read", async () => {
    const w = await seed();
    await bellRow(w.producer.userId, w.applicationB);
    await sendMessage(w.talentA.token, w.threadA, "Hello, are we on for May?");
    expect((await unreadCount(w.producer.token)).badge).toBe(2);

    await readThread(w.producer.token, w.threadA);

    // The chat is read, and so is its MESSAGE_RECEIVED row in the bell; the
    // other bell row still counts.
    expect(await unreadCount(w.producer.token)).toEqual({
      unreadCount: 1,
      badge: 1,
    });
  });

  it("drops bell rows from the badge on mark-all-read", async () => {
    const w = await seed();
    await bellRow(w.producer.userId, w.applicationA);
    await bellRow(w.producer.userId, w.applicationB);
    expect((await unreadCount(w.producer.token)).badge).toBe(2);

    await request(server())
      .post("/v1/notifications/me/read-all")
      .set("Authorization", `Bearer ${w.producer.token}`)
      .expect(200);

    expect(await unreadCount(w.producer.token)).toEqual({
      unreadCount: 0,
      badge: 0,
    });
  });

  it("never counts the sender's own messages toward their badge", async () => {
    const w = await seed();

    await sendMessage(w.talentA.token, w.threadA, "Hello, are we on for May?");

    expect(await unreadCount(w.talentA.token)).toEqual({
      unreadCount: 0,
      badge: 0,
    });
  });

  // ===========================================================================
  // Thread rules — the Messages tab's, exactly
  // ===========================================================================

  it("follows the inbox rules for chat: open threads, read marks, the other side's messages", async () => {
    const w = await seed();
    const past = new Date(Date.now() - 60_000);
    // Thread A: a SYSTEM line addressed to the talent. Its event counts
    // through its bell row, so the line itself counts for nobody.
    await prisma.message.create({
      data: {
        threadId: w.threadA,
        kind: "SYSTEM",
        toId: w.talentA.userId,
        body: "Shortlisted",
        createdAt: past,
      },
    });
    // Thread B: a producer message the talent has read since.
    await prisma.message.create({
      data: {
        threadId: w.threadB,
        fromId: w.producer.userId,
        toId: w.talentB.userId,
        body: "Thanks",
        createdAt: past,
      },
    });
    const readMark = new Date();
    await prisma.thread.update({
      where: { id: w.threadB },
      data: { talentLastReadAt: readMark },
    });

    expect(await badges.countForUser(w.talentA.userId)).toBe(0);
    expect(await badges.countForUser(w.talentB.userId)).toBe(0);
    expect(await badges.countForUser(w.producer.userId)).toBe(0);

    // Anything newer than the read mark is unread again.
    await prisma.message.create({
      data: {
        threadId: w.threadB,
        fromId: w.producer.userId,
        toId: w.talentB.userId,
        body: "One more thing",
        createdAt: new Date(readMark.getTime() + 1_000),
      },
    });
    expect(await badges.countForUser(w.talentB.userId)).toBe(1);

    // The talent's own message counts for the producer only.
    await prisma.message.create({
      data: {
        threadId: w.threadA,
        fromId: w.talentA.userId,
        toId: w.producer.userId,
        body: "Thank you!",
      },
    });
    expect(await badges.countForUser(w.producer.userId)).toBe(1);
    expect(await badges.countForUser(w.talentA.userId)).toBe(0);

    // A USER message from the other side counts the thread, once, next to
    // the still-unread SYSTEM line.
    await prisma.message.create({
      data: {
        threadId: w.threadA,
        fromId: w.producer.userId,
        toId: w.talentA.userId,
        body: "See you at the fitting",
      },
    });
    expect(await badges.countForUser(w.talentA.userId)).toBe(1);

    // Closed threads leave the count, unread lines and all.
    await prisma.thread.update({
      where: { id: w.threadA },
      data: { closedAt: new Date() },
    });
    expect(await badges.countForUser(w.producer.userId)).toBe(0);
    expect(await badges.countForUser(w.talentA.userId)).toBe(0);
  });

  it("leaves a SYSTEM-only thread out of the badge but unread in the Messages tab", async () => {
    const w = await seed();
    await prisma.message.create({
      data: {
        threadId: w.threadA,
        kind: "SYSTEM",
        toId: w.talentA.userId,
        body: "Booking offer sent",
      },
    });

    const tab = await request(server())
      .get("/v1/threads/me/unread-count")
      .set("Authorization", `Bearer ${w.talentA.token}`)
      .expect(200);
    const inbox = await request(server())
      .get("/v1/threads/me")
      .set("Authorization", `Bearer ${w.talentA.token}`)
      .expect(200);
    const items = inbox.body.items as Array<{
      id: string;
      unreadCount: number;
    }>;

    // The Messages tab counts are unchanged: the line is unread there.
    expect(tab.body).toEqual({ totalUnreadCount: 1 });
    expect(items.find((t) => t.id === w.threadA)?.unreadCount).toBe(1);
    // The icon does not count it again on top of its event's bell row.
    expect((await unreadCount(w.talentA.token)).badge).toBe(0);
  });

  it("matches the Messages tab for chat: one per thread with unread, whatever the count", async () => {
    const w = await seed();
    await sendMessage(w.talentA.token, w.threadA, "First message here");
    await sendMessage(w.talentA.token, w.threadA, "Second message here");
    await sendMessage(w.talentB.token, w.threadB, "Another thread here");

    const inbox = await request(server())
      .get("/v1/threads/me")
      .set("Authorization", `Bearer ${w.producer.token}`)
      .expect(200);
    const items = inbox.body.items as Array<{ unreadCount: number }>;
    const unreadThreads = items.filter((t) => t.unreadCount > 0).length;

    expect(unreadThreads).toBe(2);
    expect((await unreadCount(w.producer.token)).badge).toBe(unreadThreads);
  });

  // ===========================================================================
  // Push payloads
  // ===========================================================================

  it("puts the recipient's badge on a message push, counting that message", async () => {
    const w = await seed();
    await registerDevice(w.producer, TOKENS.producer);
    await bellRow(w.producer.userId, w.applicationB);
    const sent = capturePushes();

    await sendMessage(w.talentA.token, w.threadA, "Hello, are we on for May?");

    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual(
      expect.objectContaining({
        to: TOKENS.producer,
        badge: 2,
        data: expect.objectContaining({
          actionRoute: `/threads/${w.threadA}`,
          subjectType: "thread",
          subjectId: w.threadA,
        }),
      }),
    );
    // The push and the endpoint agree.
    expect((await unreadCount(w.producer.token)).badge).toBe(2);
  });

  it("gives every recipient of a batch their own badge, counted once for all", async () => {
    const w = await seed();
    await registerDevice(w.talentA, TOKENS.talentA);
    await registerDevice(w.talentB, TOKENS.talentB);
    // Talent A already has one unseen bell row and one unread thread.
    await bellRow(w.talentA.userId, w.applicationA);
    await sendMessage(w.producer.token, w.threadA, "Can you do a fitting?");
    const sent = capturePushes();
    const countForUsers = jest.spyOn(badges, "countForUsers");
    const listTokens = jest.spyOn(
      ctx.app.get(DeviceTokenRepository),
      "listLiveForUsers",
    );

    const payload: ProjectDatesChangedPayload = {
      projectId: w.projectId,
      projectTitle: "Cairo Nights",
      producerCompanyName: "Mizan Studios",
      shootStart: "2027-05-01T00:00:00.000Z",
      shootEnd: "2027-05-10T00:00:00.000Z",
      recipients: [
        { userId: w.talentA.userId, applicationId: w.applicationA },
        { userId: w.talentB.userId, applicationId: w.applicationB },
      ],
    };
    // The production emit path (ProjectService awaits emitSettled).
    await emitSettled(
      ctx.app.get(EventEmitter2),
      Events.ProjectDatesChanged,
      payload,
    );

    const byToken = new Map(sent.map((m) => [m.to, m]));
    // A: 1 bell row + 1 unread thread + the dates row this push is about.
    expect(byToken.get(TOKENS.talentA)?.badge).toBe(3);
    // B: just the dates row.
    expect(byToken.get(TOKENS.talentB)?.badge).toBe(1);
    expect(countForUsers).toHaveBeenCalledTimes(1);
    expect(listTokens).toHaveBeenCalledTimes(1);
    expect((await unreadCount(w.talentA.token)).badge).toBe(3);
    expect((await unreadCount(w.talentB.token)).badge).toBe(1);
  });

  // ===========================================================================
  // Events that also change threads (follow-up: emitAsync runs the
  // notification and messaging listeners concurrently)
  // ===========================================================================

  it("a shortlist counts once: its bell row, not the welcome line too", async () => {
    const w = await seed();
    const applicationId = await applicationWithoutThread(w, w.talentA);
    await registerDevice(w.talentA, TOKENS.talentA);
    messagingWaitsForNotifier("onShortlisted", "ensureThreadForApplication");
    const sent = capturePushes();

    await request(server())
      .post(`/v1/applications/${applicationId}/shortlist`)
      .set("Authorization", `Bearer ${w.producer.token}`)
      .expect(200);

    // The event wrote both: the shortlist bell row and a new thread whose
    // welcome SYSTEM line is unread for the talent.
    const welcome = await prisma.message.findMany({
      where: { thread: { applicationId }, kind: "SYSTEM" },
      select: { toId: true },
    });
    expect(welcome).toEqual([{ toId: w.talentA.userId }]);
    // The badge counts the event once, through its bell row, and the push
    // (sent after the thread write) agrees with the endpoint.
    expect(await unreadCount(w.talentA.token)).toEqual({
      unreadCount: 1,
      badge: 1,
    });
    expect(
      sent.filter((m) => m.to === TOKENS.talentA).map((m) => m.badge),
    ).toEqual([1]);
  });

  it("a booking offer counts once, and reading its notification clears the icon", async () => {
    const w = await seed();
    await prisma.application.update({
      where: { id: w.applicationA },
      data: { status: "SHORTLISTED" },
    });
    await registerDevice(w.talentA, TOKENS.talentA);
    const sent = capturePushes();

    await request(server())
      .post(`/v1/applications/${w.applicationA}/book`)
      .set("Authorization", `Bearer ${w.producer.token}`)
      .send({})
      .expect(201);

    // The event wrote both: a bell row and a SYSTEM line in the thread.
    const bell = await prisma.notification.findMany({
      where: { userId: w.talentA.userId, readAt: null },
      select: { id: true, type: true },
    });
    expect(bell.map((n) => n.type)).toEqual(["BOOKING_ISSUED"]);
    const lines = await prisma.message.findMany({
      where: { threadId: w.threadA, kind: "SYSTEM" },
      select: { toId: true, systemEventType: true },
    });
    expect(lines).toEqual([
      { toId: w.talentA.userId, systemEventType: "booking.issued" },
    ]);
    // One event, one count, on the push and the endpoint alike.
    expect(await unreadCount(w.talentA.token)).toEqual({
      unreadCount: 1,
      badge: 1,
    });
    expect(
      sent.filter((m) => m.to === TOKENS.talentA).map((m) => m.badge),
    ).toEqual([1]);

    // Tapping the push reads the notification: the icon clears, though the
    // SYSTEM line is still unread in the Messages tab.
    await request(server())
      .post(`/v1/notifications/${bell[0].id}/read`)
      .set("Authorization", `Bearer ${w.talentA.token}`)
      .expect(200);
    expect(await unreadCount(w.talentA.token)).toEqual({
      unreadCount: 0,
      badge: 0,
    });
  });

  it("a reject push leaves out the thread the same event closes", async () => {
    const w = await seed();
    await registerDevice(w.talentA, TOKENS.talentA);
    await sendMessage(w.producer.token, w.threadA, "Can you do a fitting?");
    expect((await unreadCount(w.talentA.token)).badge).toBe(1);
    messagingWaitsForNotifier(
      "onApplicationRejected",
      "closeThreadForApplication",
    );
    const sent = capturePushes();

    await request(server())
      .post(`/v1/applications/${w.applicationA}/reject`)
      .set("Authorization", `Bearer ${w.producer.token}`)
      .expect(200);

    // The rejected row counts; the closed thread no longer does, unread chat
    // and all (and the MESSAGE_RECEIVED row never did).
    expect(await unreadCount(w.talentA.token)).toEqual({
      unreadCount: 2,
      badge: 1,
    });
    expect(
      sent.filter((m) => m.to === TOKENS.talentA).map((m) => m.badge),
    ).toEqual([1]);
  });

  // ===========================================================================
  // A chat or a push that was opened shows as read in the bell list
  // ===========================================================================

  /** The user's MESSAGE_RECEIVED rows, by thread, with whether each is read. */
  async function chatRows(userId: string) {
    const rows = await prisma.notification.findMany({
      where: { userId, type: "MESSAGE_RECEIVED" },
      select: { subjectId: true, readAt: true },
      orderBy: { createdAt: "asc" },
    });
    return rows.map((r) => [r.subjectId, r.readAt !== null]);
  }

  it("reading a chat marks the reader's own rows for that chat read, and nothing else", async () => {
    const w = await seed();
    await bellRow(w.producer.userId, w.applicationB);
    await sendMessage(w.talentA.token, w.threadA, "Hello, are we on for May?");
    await sendMessage(w.talentA.token, w.threadA, "I can bring my wardrobe");
    await sendMessage(w.talentB.token, w.threadB, "Is the part still open?");
    await sendMessage(w.producer.token, w.threadA, "Yes, see you then");
    expect(await unreadCount(w.producer.token)).toEqual({
      unreadCount: 4,
      badge: 3,
    });

    await readThread(w.producer.token, w.threadA);

    expect(await chatRows(w.producer.userId)).toEqual([
      [w.threadA, true],
      [w.threadA, true],
      [w.threadB, false],
    ]);
    // Talent A's row for the producer's reply is theirs: untouched.
    expect(await chatRows(w.talentA.userId)).toEqual([[w.threadA, false]]);
    // The other bell row stays unread. The count is fresh at once.
    expect(
      await prisma.notification.count({
        where: { userId: w.producer.userId, readAt: null },
      }),
    ).toBe(2);
    expect(await unreadCount(w.producer.token)).toEqual({
      unreadCount: 2,
      badge: 2,
    });
  });

  it("marking all chats read marks every chat row of the caller read, only those", async () => {
    const w = await seed();
    await bellRow(w.producer.userId, w.applicationB);
    await sendMessage(w.talentA.token, w.threadA, "Hello, are we on for May?");
    await sendMessage(w.talentB.token, w.threadB, "Is the part still open?");
    await sendMessage(w.producer.token, w.threadA, "Yes, see you then");
    expect((await unreadCount(w.producer.token)).unreadCount).toBe(3);

    await request(server())
      .post("/v1/threads/mark-all-read")
      .set("Authorization", `Bearer ${w.producer.token}`)
      .send({})
      .expect(200);

    expect(await chatRows(w.producer.userId)).toEqual([
      [w.threadA, true],
      [w.threadB, true],
    ]);
    expect(await chatRows(w.talentA.userId)).toEqual([[w.threadA, false]]);
    expect(await unreadCount(w.producer.token)).toEqual({
      unreadCount: 1,
      badge: 1,
    });
  });

  it("a push carries its bell row's id, and marking that id read clears the row", async () => {
    const w = await seed();
    await registerDevice(w.producer, TOKENS.producer);
    const sent = capturePushes();

    await sendMessage(w.talentA.token, w.threadA, "Hello, are we on for May?");

    const row = await prisma.notification.findFirstOrThrow({
      where: { userId: w.producer.userId, type: "MESSAGE_RECEIVED" },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0].data).toEqual(
      expect.objectContaining({
        notificationId: row.id,
        actionRoute: `/threads/${w.threadA}`,
      }),
    );

    // The tap: the app marks that row read with the existing endpoint.
    const res = await request(server())
      .post(`/v1/notifications/${row.id}/read`)
      .set("Authorization", `Bearer ${w.producer.token}`)
      .expect(200);
    expect(res.body.readAt).not.toBeNull();
    expect((await unreadCount(w.producer.token)).unreadCount).toBe(0);
  });

  it("gives every push of a batch its own recipient's row id", async () => {
    const w = await seed();
    await registerDevice(w.talentA, TOKENS.talentA);
    await registerDevice(w.talentB, TOKENS.talentB);
    const sent = capturePushes();

    const payload: ProjectDatesChangedPayload = {
      projectId: w.projectId,
      projectTitle: "Cairo Nights",
      producerCompanyName: "Mizan Studios",
      shootStart: "2027-05-01T00:00:00.000Z",
      shootEnd: "2027-05-10T00:00:00.000Z",
      recipients: [
        { userId: w.talentA.userId, applicationId: w.applicationA },
        { userId: w.talentB.userId, applicationId: w.applicationB },
      ],
    };
    await emitSettled(
      ctx.app.get(EventEmitter2),
      Events.ProjectDatesChanged,
      payload,
    );

    const rows = await prisma.notification.findMany({
      where: { type: "PROJECT_DATES_CHANGED" },
      select: { id: true, userId: true },
    });
    const rowFor = new Map(rows.map((r) => [r.userId, r.id]));
    const idByToken = new Map(
      sent.map((m) => [
        m.to,
        (m.data as { notificationId?: string })?.notificationId,
      ]),
    );
    expect(idByToken.get(TOKENS.talentA)).toBe(rowFor.get(w.talentA.userId));
    expect(idByToken.get(TOKENS.talentB)).toBe(rowFor.get(w.talentB.userId));
    expect(rowFor.get(w.talentA.userId)).not.toBe(rowFor.get(w.talentB.userId));
  });
});
