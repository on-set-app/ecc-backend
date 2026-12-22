// =============================================================================
// UX phase B8 — the push switch, end to end against a real Postgres.
//   GET   /v1/me/notification-settings   → { pushEnabled } (default true)
//   PATCH /v1/me/notification-settings   { pushEnabled } → the same
// With push off, no push of any kind goes out to that account (the filter is
// in the live-token read every fan-out uses), the bell row is still written,
// device tokens stay registered, and switching back on works at once. Expo is
// the integration stub; the messages it is handed are captured with a spy.
// =============================================================================
import request from "supertest";
import type { Server } from "node:http";

import { Expo, type ExpoPushMessage } from "expo-server-sdk";
import type { Prisma } from "@prisma/client";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import {
  NotificationSender,
  type SendNotificationArgs,
} from "../../src/modules/notification/notification.sender";
import { DeviceTokenRepository } from "../../src/modules/push/device-token.repository";
import { PushService } from "../../src/modules/push/push.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

interface Party {
  userId: string;
  token: string;
  device: string;
}

describe("integration — push switch (UX B8)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let tokens: TokenService;
  let server: Server;
  let seq = 0;

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    tokens = ctx.app.get(TokenService);
    server = ctx.app.getHttpServer() as Server;
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    jest.restoreAllMocks();
    await ctx.app.get(RedisService).getClient().flushdb();
    for (let attempt = 1; ; attempt += 1) {
      try {
        await prisma.$executeRawUnsafe('TRUNCATE TABLE "User" CASCADE');
        return;
      } catch (err) {
        const deadlock = String(err).includes("40P01");
        if (!deadlock || attempt >= 5) throw err;
        await new Promise((r) => setTimeout(r, 100 * attempt));
      }
    }
  });

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const settings = "/v1/me/notification-settings";

  async function makeUser(
    role: "TALENT" | "PRODUCER" | "ADMIN",
    data: Partial<Prisma.UserUncheckedCreateInput> = {},
  ): Promise<Party> {
    seq += 1;
    const user = await prisma.user.create({
      data: {
        phone: `+2016${String(seq).padStart(8, "0")}`,
        role,
        roleConfirmedAt: new Date(),
        locale: "en",
        ...data,
      },
    });
    const pair = await tokens.issuePair({ userId: user.id, role });
    return {
      userId: user.id,
      token: pair.accessToken,
      device: `ExponentPushToken[b8-${seq}]`,
    };
  }

  async function registerDevice(party: Party): Promise<void> {
    await request(server)
      .post("/v1/me/devices")
      .set(auth(party.token))
      .send({ token: party.device, platform: "IOS" })
      .expect(200);
  }

  async function setPush(party: Party, pushEnabled: boolean): Promise<void> {
    const res = await request(server)
      .patch(settings)
      .set(auth(party.token))
      .send({ pushEnabled });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ pushEnabled });
  }

  /** Every message handed to Expo from here on. */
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

  const shortlisted = (recipientUserId: string): SendNotificationArgs => ({
    type: "APPLICATION_SHORTLISTED",
    recipientUserId,
    tokens: { producer: "Nile Studio", role: "Lead", project: "Cairo Nights" },
    subjectType: "application",
    subjectId: `app-${recipientUserId}`,
    actionRoute: null,
  });

  const bellRows = (userId: string) =>
    prisma.notification.count({ where: { userId } });

  // ---------------------------------------------------------------------------
  // The settings routes
  // ---------------------------------------------------------------------------

  it("401s without a token, 403s an admin token", async () => {
    await request(server).get(settings).expect(401);
    await request(server)
      .patch(settings)
      .send({ pushEnabled: false })
      .expect(401);
    const admin = await makeUser("ADMIN");
    await request(server).get(settings).set(auth(admin.token)).expect(403);
  });

  it("defaults to on for every account, talent and producer", async () => {
    for (const role of ["TALENT", "PRODUCER"] as const) {
      const party = await makeUser(role);
      const res = await request(server).get(settings).set(auth(party.token));
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ pushEnabled: true });
    }
  });

  it("switches off and on, and reads back what it stored", async () => {
    const party = await makeUser("TALENT");
    await setPush(party, false);
    expect(
      (await request(server).get(settings).set(auth(party.token))).body,
    ).toEqual({ pushEnabled: false });
    // Idempotent.
    await setPush(party, false);
    await setPush(party, true);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: party.userId } }))
        .pushEnabled,
    ).toBe(true);
  });

  it("refuses a body without a boolean pushEnabled", async () => {
    const party = await makeUser("TALENT");
    for (const body of [{}, { pushEnabled: "false" }, { pushEnabled: null }]) {
      const res = await request(server)
        .patch(settings)
        .set(auth(party.token))
        .send(body);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("VALIDATION_FAILED");
    }
  });

  it("refuses a suspended account's change (writes are blocked)", async () => {
    const party = await makeUser("TALENT", { suspendedAt: new Date() });
    const res = await request(server)
      .patch(settings)
      .set(auth(party.token))
      .send({ pushEnabled: false });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("ACCOUNT_SUSPENDED");
  });

  // ---------------------------------------------------------------------------
  // Delivery
  // ---------------------------------------------------------------------------

  it("a batch skips the account with push off and still pushes the other", async () => {
    const off = await makeUser("TALENT");
    const on = await makeUser("TALENT");
    await registerDevice(off);
    await registerDevice(on);
    await setPush(off, false);
    const sent = capturePushes();

    await ctx.app
      .get(NotificationSender)
      .sendMany([shortlisted(off.userId), shortlisted(on.userId)]);

    expect(sent.map((m) => m.to)).toEqual([on.device]);
    // Both bell rows are written.
    expect(await bellRows(off.userId)).toBe(1);
    expect(await bellRows(on.userId)).toBe(1);
    // The switched-off device stays registered and live.
    const device = await prisma.deviceToken.findUniqueOrThrow({
      where: { token: off.device },
    });
    expect(device.revokedAt).toBeNull();
  });

  it("a single notification to a switched-off account writes the bell row and sends nothing", async () => {
    const off = await makeUser("PRODUCER");
    await registerDevice(off);
    await setPush(off, false);
    const sent = capturePushes();

    await ctx.app.get(NotificationSender).send(shortlisted(off.userId));

    expect(sent).toEqual([]);
    expect(await bellRows(off.userId)).toBe(1);
  });

  it("PushService itself sends nothing to that account (every caller goes through it)", async () => {
    const off = await makeUser("TALENT");
    const on = await makeUser("TALENT");
    await registerDevice(off);
    await registerDevice(on);
    await setPush(off, false);
    const sent = capturePushes();

    const result = await ctx.app.get(PushService).fanOutMany([
      { recipientUserId: off.userId, title: "t", body: "b" },
      { recipientUserId: on.userId, title: "t", body: "b" },
    ]);

    expect(result.accepted).toBe(1);
    expect(sent.map((m) => m.to)).toEqual([on.device]);
    // The live-token read leaves the account out in the same query.
    const live = await ctx.app
      .get(DeviceTokenRepository)
      .listLiveForUsers([off.userId, on.userId]);
    expect(live.map((t) => t.token)).toEqual([on.device]);
  });

  it("still registers a device while push is off (old builds register on launch)", async () => {
    const off = await makeUser("TALENT");
    await setPush(off, false);
    await registerDevice(off);
    expect(
      await prisma.deviceToken.count({ where: { userId: off.userId } }),
    ).toBe(1);
  });

  it("pushes again as soon as the account switches back on", async () => {
    const party = await makeUser("TALENT");
    await registerDevice(party);
    await setPush(party, false);
    const sent = capturePushes();
    await ctx.app.get(NotificationSender).send(shortlisted(party.userId));
    expect(sent).toEqual([]);

    await setPush(party, true);
    await ctx.app.get(NotificationSender).send(shortlisted(party.userId));
    expect(sent.map((m) => m.to)).toEqual([party.device]);
    expect(await bellRows(party.userId)).toBe(2);
  });
});
