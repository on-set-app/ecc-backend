import { createHmac, randomUUID } from "node:crypto";
import request from "supertest";

import type { ReferralCode, User } from "@prisma/client";

import { AppConfigService } from "../../src/config/config.service";
import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { DiditClient } from "../../src/modules/verification/didit.client";
import { DiditService } from "../../src/modules/verification/didit.service";
import { ReferralFixtures } from "../helpers/referral";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// Talent referral program — qualification on ID approval (contract §6):
// seat back (cap 20), Founding Talent at 3, REFERRAL_SEAT_EARNED, idempotent,
// flagged never qualifies. Both approval paths: admin approve and the live
// Didit webhook.
// =============================================================================

const PREFIX = `refq-${process.pid}-`;
const P = `RQ${process.pid}`;
const CAMPAIGN = `${P}CAMP`;

const workflowId = randomUUID();
const applicationId = randomUUID();
const webhookSecret = "referral-qualification-webhook-secret";
const decisions = new Map<
  string,
  {
    session_id: string;
    vendor_data: string;
    workflow_id: string;
    status: string;
  }
>();
const client = {
  create: jest.fn(async (userId: string) => {
    const session = {
      session_id: randomUUID(),
      vendor_data: userId,
      workflow_id: workflowId,
      status: "Not Started",
    };
    decisions.set(session.session_id, session);
    return {
      ...session,
      url: `https://verify.didit.me/ar/session/${session.session_id}`,
      expires_at: new Date(Date.now() + 86_400_000).toISOString(),
    };
  }),
  decision: jest.fn(async (id: string) => ({ ...decisions.get(id)! })),
};

describe("integration — referral qualification on ID approval", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let fx: ReferralFixtures;
  let admin: User;
  let adminBearer: string;
  let n = 0;
  const server = () => ctx.app.getHttpServer();
  const nextCode = () => `${P}C${++n}`;

  beforeAll(async () => {
    const config = AppConfigService.fromProcessEnv();
    Object.defineProperty(config, "didit", {
      get: () => ({
        environment: "live",
        apiKey: "test-key",
        webhookSecret,
        workflowId,
        applicationId,
      }),
    });
    ctx = await createTestApp((b) =>
      b
        .overrideProvider(AppConfigService)
        .useValue(config)
        .overrideProvider(DiditClient)
        .useValue(client),
    );
    prisma = ctx.app.get(PrismaService);
    fx = new ReferralFixtures(prisma, ctx, PREFIX);
    await fx.sweep([CAMPAIGN]);
    admin = await fx.newSignup({ role: "ADMIN", roleConfirmedAt: new Date() });
    adminBearer = await fx.bearer(admin);
  });

  afterAll(async () => {
    await prisma.verification.deleteMany({
      where: { user: { email: { startsWith: PREFIX } } },
    });
    await fx.sweep([CAMPAIGN]);
    await ctx.close();
  });

  async function inviterWithCode(maxUses?: number) {
    const owner = await fx.talent("Mona Hassan");
    const code = await fx.personalCode(
      owner.id,
      nextCode(),
      maxUses === undefined ? {} : { maxUses },
    );
    return { owner, code };
  }

  /** A talent who redeemed `code` at sign-up (the seat already taken). */
  async function invitee(code: ReferralCode, flagged = false): Promise<User> {
    const user = await fx.talent("Omar Ali");
    await prisma.$transaction([
      prisma.referralRedemption.create({
        data: {
          codeId: code.id,
          userId: user.id,
          inviterUserId: code.ownerUserId,
          flagged,
        },
      }),
      prisma.referralCode.update({
        where: { id: code.id },
        data: { usesCount: { increment: 1 } },
      }),
      prisma.user.update({
        where: { id: user.id },
        data: { referredByUserId: code.ownerUserId, referralCodeId: code.id },
      }),
    ]);
    return user;
  }

  /** File a national ID for `user` and approve it as the admin. */
  async function approveId(user: User) {
    const v = await prisma.verification.create({
      data: {
        userId: user.id,
        kind: "NATIONAL_ID",
        documentKey: `private/identity/${user.id}/front.jpg`,
      },
    });
    await request(server())
      .post(`/v1/admin/verifications/${v.id}/approve`)
      .set("Authorization", adminBearer)
      .send({})
      .expect(200);
  }

  const codeRow = (id: string) =>
    prisma.referralCode.findUniqueOrThrow({ where: { id } });
  const redemptionOf = (userId: string) =>
    prisma.referralRedemption.findUniqueOrThrow({ where: { userId } });
  const seatNotes = (userId: string) =>
    prisma.notification.findMany({
      where: { userId, type: "REFERRAL_SEAT_EARNED" },
    });

  describe("admin approval", () => {
    it("qualifies the redemption, gives the inviter a seat back and tells them", async () => {
      const { owner, code } = await inviterWithCode();
      const user = await invitee(code);

      await approveId(user);

      expect((await redemptionOf(user.id)).qualifiedAt).not.toBeNull();
      const after = await codeRow(code.id);
      expect(after.maxUses).toBe(6);
      expect(after.usesCount).toBe(1);
      const notes = await seatNotes(owner.id);
      expect(notes).toHaveLength(1);
      // seatsLeft = 6 - 1 = 5, in the owner's locale (default English).
      expect(notes[0]!.body).toContain("5");
      expect(notes[0]!.actionRoute).toBe("/invite-friends");

      const mine = await request(server())
        .get("/v1/me/referrals")
        .set("Authorization", await fx.bearer(owner))
        .expect(200);
      expect(mine.body).toMatchObject({
        seatsTotal: 6,
        seatsUsed: 1,
        seatsLeft: 5,
        qualifiedCount: 1,
        foundingTalent: false,
      });
      expect(mine.body.invitees[0]).toMatchObject({
        id: user.id,
        status: "VERIFIED",
      });
    });

    it("is idempotent: a second approval adds no seat and no notification", async () => {
      const { owner, code } = await inviterWithCode();
      const user = await invitee(code);

      await approveId(user);
      const first = await redemptionOf(user.id);
      await approveId(user);

      expect((await redemptionOf(user.id)).qualifiedAt).toEqual(
        first.qualifiedAt,
      );
      expect((await codeRow(code.id)).maxUses).toBe(6);
      expect(await seatNotes(owner.id)).toHaveLength(1);
    });

    it("stops at the cap of 20 seats: qualified, but no seat and no notification", async () => {
      const { owner, code } = await inviterWithCode(20);
      const user = await invitee(code);

      await approveId(user);

      expect((await redemptionOf(user.id)).qualifiedAt).not.toBeNull();
      expect((await codeRow(code.id)).maxUses).toBe(20);
      expect(await seatNotes(owner.id)).toHaveLength(0);
    });

    it("makes the inviter a Founding Talent at the third qualified invitee", async () => {
      const { owner, code } = await inviterWithCode();
      const invitees = [
        await invitee(code),
        await invitee(code),
        await invitee(code),
      ];
      const profile = () =>
        prisma.talentProfile.findUniqueOrThrow({ where: { userId: owner.id } });

      await approveId(invitees[0]!);
      await approveId(invitees[1]!);
      expect((await profile()).foundingTalentAt).toBeNull();

      await approveId(invitees[2]!);
      const founded = await profile();
      expect(founded.foundingTalentAt).not.toBeNull();
      expect((await codeRow(code.id)).maxUses).toBe(8);
      expect(await seatNotes(owner.id)).toHaveLength(3);

      const own = await request(server())
        .get("/v1/talents/me")
        .set("Authorization", await fx.bearer(owner))
        .expect(200);
      expect(own.body.foundingTalent).toBe(true);
      const pub = await request(server())
        .get(`/v1/talents/${founded.id}`)
        .expect(200);
      expect(pub.body.foundingTalent).toBe(true);
    });

    it("never qualifies a flagged (self-referral) redemption", async () => {
      const { owner, code } = await inviterWithCode();
      const user = await invitee(code, true);

      await approveId(user);

      expect((await redemptionOf(user.id)).qualifiedAt).toBeNull();
      expect((await codeRow(code.id)).maxUses).toBe(5);
      expect(await seatNotes(owner.id)).toHaveLength(0);
    });

    it("qualifies a campaign redemption without giving anyone a seat", async () => {
      const code = await prisma.referralCode.create({
        data: { code: CAMPAIGN, kind: "CAMPAIGN", label: "Test", maxUses: 50 },
      });
      const user = await invitee(code);

      await approveId(user);

      expect((await redemptionOf(user.id)).qualifiedAt).not.toBeNull();
      expect((await codeRow(code.id)).maxUses).toBe(50);
    });

    it("leaves a talent without a redemption alone", async () => {
      const user = await fx.talent("Solo Talent");
      await approveId(user);
      expect(
        await prisma.referralRedemption.count({ where: { userId: user.id } }),
      ).toBe(0);
    });
  });

  describe("live Didit approval", () => {
    function webhook(sessionId: string, userId: string) {
      const timestamp = Math.floor(Date.now() / 1000);
      const raw = JSON.stringify({
        event_id: randomUUID(),
        webhook_type: "status.updated",
        session_id: sessionId,
        application_id: applicationId,
        environment: "live",
        vendor_data: userId,
        timestamp,
        status: "Approved",
      });
      return request(server())
        .post("/v1/verifications/didit/webhook")
        .set("Content-Type", "application/json")
        .set("x-timestamp", String(timestamp))
        .set(
          "x-signature",
          createHmac("sha256", webhookSecret).update(raw).digest("hex"),
        )
        .send(raw);
    }

    it("qualifies once: a replayed webhook adds no second seat", async () => {
      const { owner, code } = await inviterWithCode();
      const user = await invitee(code);
      const { verificationId } = await ctx.app
        .get(DiditService)
        .start(user.id, "ar");
      const { sessionId } = await prisma.diditVerification.findUniqueOrThrow({
        where: { verificationId },
      });
      decisions.get(sessionId!)!.status = "Approved";

      await webhook(sessionId!, user.id).expect(200);
      expect((await redemptionOf(user.id)).qualifiedAt).not.toBeNull();
      expect((await codeRow(code.id)).maxUses).toBe(6);

      await webhook(sessionId!, user.id).expect(200);
      expect((await codeRow(code.id)).maxUses).toBe(6);
      expect(await seatNotes(owner.id)).toHaveLength(1);
    });
  });
});
