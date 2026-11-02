import request from "supertest";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// QA 2026-11-02 — lifecycle slice.
// -----------------------------------------------------------------------------
//   - SYSTEM lines render for the viewer (side + locale); the actor's own
//     line never counts as unread for them; unread respects the read mark.
//   - Blocks stop messaging in both directions.
//   - Account deletion cascades (producer and talent) and its refresh code.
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
      "تم اختيارك في القائمة المختصرة",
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

    for (const token of [w.producerToken, w.talentToken]) {
      const res = await request(server())
        .post(`/v1/threads/${threadId}/messages`)
        .set("Authorization", `Bearer ${token}`)
        .send({ body: "hello" })
        .expect(403);
      expect(res.body.code).toBe("THREAD_BLOCKED");
    }
    const view = await request(server())
      .get(`/v1/threads/${threadId}`)
      .set("Authorization", `Bearer ${w.producerToken}`)
      .expect(200);
    expect(view.body.state).toBe("CLOSED");
  });
});
