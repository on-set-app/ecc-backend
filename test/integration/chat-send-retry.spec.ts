import { Expo, type ExpoPushMessage } from "expo-server-sdk";
import request from "supertest";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// Chat send retries: POST /v1/threads/:id/messages with a clientMessageId.
// -----------------------------------------------------------------------------
// The app shows a message at once and may send it again when the answer is
// lost. The same clientMessageId from the same sender must answer with the
// stored message: one row, one bell row, one push. The id comes back on the
// sender's own messages only, so the app can match its bubble.
// =============================================================================

const PHONES = {
  producer: "+201077910001",
  talentA: "+201077910002",
  talentB: "+201077910003",
};
const PRODUCER_PUSH = "ExponentPushToken[retry-producer]";
const CID = "6f1c2a7e-0b4d-4f1e-9a51-3c2d1e0f9a88";

interface Party {
  userId: string;
  profileId: string;
  token: string;
}

describe("integration — chat send retries (clientMessageId)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let tokens: TokenService;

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

  async function seed() {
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
    const threadFor = async (talent: Party) => {
      const application = await prisma.application.create({
        data: {
          roleId: role.id,
          talentId: talent.profileId,
          selectedMediaIds: [],
        },
      });
      const thread = await prisma.thread.create({
        data: {
          applicationId: application.id,
          talentId: talent.profileId,
          producerId: producer.profileId,
        },
      });
      return thread.id;
    };
    const threadA = await threadFor(talentA);
    const threadB = await threadFor(talentB);
    await request(server())
      .post("/v1/me/devices")
      .set("Authorization", `Bearer ${producer.token}`)
      .send({ token: PRODUCER_PUSH, platform: "IOS" })
      .expect(200);
    return { producer, talentA, talentB, threadA, threadB };
  }

  function send(token: string, threadId: string, body: object) {
    return request(server())
      .post(`/v1/threads/${threadId}/messages`)
      .set("Authorization", `Bearer ${token}`)
      .send(body);
  }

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
  });

  afterAll(async () => {
    await cleanup();
    await ctx.close();
  });

  beforeEach(async () => {
    await cleanup();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("answers a retry with the stored message: one row, one bell row, one push", async () => {
    const w = await seed();
    const sent = capturePushes();

    const first = await send(w.talentA.token, w.threadA, {
      body: "Hello, are we on for May?",
      clientMessageId: CID,
    }).expect(201);
    const again = await send(w.talentA.token, w.threadA, {
      body: "Hello, are we on for May?",
      clientMessageId: CID,
    }).expect(201);

    expect(first.body.message.clientMessageId).toBe(CID);
    expect(again.body.message).toEqual(first.body.message);
    expect(await prisma.message.count({ where: { threadId: w.threadA } })).toBe(
      1,
    );
    expect(
      await prisma.notification.count({
        where: { userId: w.producer.userId, type: "MESSAGE_RECEIVED" },
      }),
    ).toBe(1);
    expect(sent).toHaveLength(1);
  });

  it("stores one message when two copies of the same send race", async () => {
    const w = await seed();

    const [a, b] = await Promise.all([
      send(w.talentA.token, w.threadA, {
        body: "Same text",
        clientMessageId: CID,
      }),
      send(w.talentA.token, w.threadA, {
        body: "Same text",
        clientMessageId: CID,
      }),
    ]);

    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.body.message.id).toBe(b.body.message.id);
    expect(await prisma.message.count({ where: { threadId: w.threadA } })).toBe(
      1,
    );
    expect(
      await prisma.notification.count({
        where: { userId: w.producer.userId, type: "MESSAGE_RECEIVED" },
      }),
    ).toBe(1);
  });

  it("keeps the sanitization report on a retried flagged message", async () => {
    const w = await seed();
    const body = {
      body: "Call me at +201012345678 tomorrow",
      clientMessageId: CID,
    };

    const first = await send(w.talentA.token, w.threadA, body).expect(201);
    const again = await send(w.talentA.token, w.threadA, body).expect(201);

    expect(first.body.sanitization.detected).toContain("PHONE");
    expect(again.body.sanitization).toEqual(first.body.sanitization);
    expect(again.body.message.id).toBe(first.body.message.id);
  });

  it("refuses the same id for another thread with 409 CLIENT_MESSAGE_ID_REUSED", async () => {
    const w = await seed();
    await send(w.producer.token, w.threadA, {
      body: "Hello Sara",
      clientMessageId: CID,
    }).expect(201);

    const res = await send(w.producer.token, w.threadB, {
      body: "Hello Mona",
      clientMessageId: CID,
    }).expect(409);

    expect(res.body.code).toBe("CONFLICT");
    expect(res.body.params).toEqual({ reason: "CLIENT_MESSAGE_ID_REUSED" });
    expect(await prisma.message.count({ where: { threadId: w.threadB } })).toBe(
      0,
    );
  });

  it("lets two senders use the same id, and sends without an id as before", async () => {
    const w = await seed();

    await send(w.talentA.token, w.threadA, {
      body: "From Sara",
      clientMessageId: CID,
    }).expect(201);
    await send(w.producer.token, w.threadA, {
      body: "From Mizan",
      clientMessageId: CID,
    }).expect(201);
    await send(w.talentA.token, w.threadA, { body: "No id" }).expect(201);
    await send(w.talentA.token, w.threadA, { body: "No id" }).expect(201);

    expect(await prisma.message.count({ where: { threadId: w.threadA } })).toBe(
      4,
    );
  });

  it("shows the id on the reader's own messages only", async () => {
    const w = await seed();
    await send(w.talentA.token, w.threadA, {
      body: "From Sara",
      clientMessageId: CID,
    }).expect(201);

    const list = async (token: string) =>
      (
        await request(server())
          .get(`/v1/threads/${w.threadA}/messages`)
          .set("Authorization", `Bearer ${token}`)
          .expect(200)
      ).body.items as { clientMessageId: string | null }[];

    expect((await list(w.talentA.token)).map((m) => m.clientMessageId)).toEqual(
      [CID],
    );
    expect(
      (await list(w.producer.token)).map((m) => m.clientMessageId),
    ).toEqual([null]);
  });

  it("refuses a malformed id with 400", async () => {
    const w = await seed();
    for (const clientMessageId of ["short", "has space 1234", "a".repeat(65)]) {
      await send(w.talentA.token, w.threadA, {
        body: "Hi",
        clientMessageId,
      }).expect(400);
    }
    expect(await prisma.message.count()).toBe(0);
  });
});
