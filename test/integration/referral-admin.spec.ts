import request from "supertest";

import type { ReferralCode, User } from "@prisma/client";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { AdminReferralActionsService } from "../../src/modules/admin/referrals/admin-referral-actions.service";
import { AdminUsersService } from "../../src/modules/admin/users/admin-users.service";
import { ReferralFixtures } from "../helpers/referral";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// Talent referral program — admin back office (contract §7).
// =============================================================================

const PREFIX = `refadm-${process.pid}-`;
const P = `ADM${process.pid}`;
const BASE = "/v1/admin/referrals";

describe("integration — admin referrals", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let fx: ReferralFixtures;
  let admin: User;
  let auth: string;
  let n = 0;
  const campaignCodes: string[] = [];
  const server = () => ctx.app.getHttpServer();
  const nextCode = () => `${P}C${++n}`;

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    fx = new ReferralFixtures(prisma, ctx, PREFIX);
    await fx.sweep();
    admin = await fx.newSignup({ role: "ADMIN", roleConfirmedAt: new Date() });
    auth = await fx.bearer(admin);
  });

  afterAll(async () => {
    await fx.sweep(campaignCodes);
    await ctx.close();
  });

  const get = (path: string) =>
    request(server()).get(`${BASE}${path}`).set("Authorization", auth);
  const post = (path: string, body: object) =>
    request(server())
      .post(`${BASE}${path}`)
      .set("Authorization", auth)
      .send(body);
  const patch = (path: string, body: object) =>
    request(server())
      .patch(`${BASE}${path}`)
      .set("Authorization", auth)
      .send(body);

  async function campaign(body: Record<string, unknown> = {}) {
    const res = await post("/codes", {
      code: nextCode(),
      label: "Campaign",
      maxUses: 10,
      ...body,
    }).expect(201);
    campaignCodes.push(res.body.code);
    return res.body;
  }

  /** A talent who joined through `code`, optionally flagged / qualified. */
  async function joiner(
    code: Pick<ReferralCode, "id" | "ownerUserId">,
    over: { flagged?: boolean; qualified?: boolean; suspended?: boolean } = {},
  ): Promise<User> {
    const user = await fx.talent("Omar Ali");
    if (over.suspended) {
      await prisma.user.update({
        where: { id: user.id },
        data: { suspendedAt: new Date(), suspensionReason: "earlier" },
      });
    }
    await prisma.referralRedemption.create({
      data: {
        codeId: code.id,
        userId: user.id,
        inviterUserId: code.ownerUserId,
        flagged: over.flagged ?? false,
        qualifiedAt: over.qualified ? new Date() : null,
      },
    });
    await prisma.referralCode.update({
      where: { id: code.id },
      data: { usesCount: { increment: 1 } },
    });
    return user;
  }

  const auditRows = (action: string, subjectId?: string) =>
    prisma.auditLog.findMany({
      where: { actorId: admin.id, action, ...(subjectId ? { subjectId } : {}) },
    });

  it("is admin-only", async () => {
    const talent = await fx.talent();
    await request(server())
      .get(`${BASE}/settings`)
      .set("Authorization", await fx.bearer(talent))
      .expect(403);
    await request(server()).get(`${BASE}/settings`).expect(401);
  });

  describe("settings", () => {
    afterEach(() => fx.resetSwitch());

    it("reads the defaults, takes a partial update and audits it", async () => {
      const before = await get("/settings").expect(200);
      expect(before.body).toEqual({
        talentReferralRequired: false,
        referralsPaused: false,
        referralsPausedMessage: null,
      });

      const res = await request(server())
        .put(`${BASE}/settings`)
        .set("Authorization", auth)
        .send({ talentReferralRequired: true })
        .expect(200);
      expect(res.body.talentReferralRequired).toBe(true);
      expect(res.body.referralsPaused).toBe(false);

      const pub = await request(server())
        .get("/v1/public/signup-config")
        .expect(200);
      expect(pub.body.talentReferralRequired).toBe(true);
      expect(await auditRows("admin.referral_settings_update")).toHaveLength(1);
    });

    it("records when the switch went on, keeps it while on, clears it when off", async () => {
      const put = (body: object) =>
        request(server())
          .put(`${BASE}/settings`)
          .set("Authorization", auth)
          .send(body)
          .expect(200);
      const stored = async () =>
        (
          (
            await prisma.appSetting.findUniqueOrThrow({
              where: { key: "referrals" },
            })
          ).value as Record<string, unknown>
        ).talentReferralRequiredSince;

      const t0 = Date.now();
      const on = await put({ talentReferralRequired: true });
      // Internal: never on the wire.
      expect(on.body).not.toHaveProperty("talentReferralRequiredSince");
      const since = await stored();
      expect(typeof since).toBe("string");
      expect(new Date(since as string).getTime()).toBeGreaterThanOrEqual(
        t0 - 1000,
      );

      await put({ talentReferralRequired: true });
      await put({ referralsPaused: true });
      expect(await stored()).toBe(since);

      await put({ talentReferralRequired: false });
      expect(await stored()).toBeNull();
      const pub = await request(server())
        .get("/v1/public/signup-config")
        .expect(200);
      expect(pub.body).not.toHaveProperty("talentReferralRequiredSince");
    });

    it("refuses an unknown key", async () => {
      await request(server())
        .put(`${BASE}/settings`)
        .set("Authorization", auth)
        .send({ somethingElse: true })
        .expect(400);
    });
  });

  describe("codes", () => {
    it("creates a campaign code, normalised, and audits it", async () => {
      const raw = `onset-${P.toLowerCase()}-fest`;
      const res = await post("/codes", {
        code: raw,
        label: "Festival",
        partnerName: "Cairo Film Week",
        maxUses: 200,
      }).expect(201);
      campaignCodes.push(res.body.code);
      expect(res.body).toMatchObject({
        code: `${P}FEST`,
        displayCode: `ONSET-${P}FEST`,
        kind: "CAMPAIGN",
        status: "ACTIVE",
        label: "Festival",
        partnerName: "Cairo Film Week",
        ownerUserId: null,
        maxUses: 200,
        usesCount: 0,
        qualifiedCount: 0,
        flaggedCount: 0,
        expiresAt: null,
      });
      expect(
        await auditRows("admin.referral_code_create", res.body.id),
      ).toHaveLength(1);

      const check = await request(server())
        .get(`/v1/referrals/${P}-fest`)
        .expect(200);
      expect(check.body).toMatchObject({ valid: true, kind: "CAMPAIGN" });
    });

    it("answers 409 REFERRAL_CODE_TAKEN for a code that exists", async () => {
      const first = await campaign();
      const res = await post("/codes", {
        code: first.code.toLowerCase(),
        label: "Again",
        maxUses: 5,
      }).expect(409);
      expect(res.body.code).toBe("REFERRAL_CODE_TAKEN");
    });

    it("generates a code when none is given, and refuses a too-short one", async () => {
      const res = await post("/codes", { label: "Auto", maxUses: 3 }).expect(
        201,
      );
      campaignCodes.push(res.body.code);
      expect(res.body.code).toMatch(/^[2-9A-HJKMNP-Z]{8}$/);
      await post("/codes", { code: "ONSET-AB", label: "x", maxUses: 3 }).expect(
        400,
      );
      await post("/codes", { label: "x", maxUses: 0 }).expect(400);
    });

    it("lists newest first with filters, search and a cursor", async () => {
      const a = await campaign({ label: `${P} list alpha` });
      const b = await campaign({ label: `${P} list beta` });
      const page1 = await get(
        `/codes?kind=CAMPAIGN&q=${encodeURIComponent(`${P} list`)}&limit=1`,
      ).expect(200);
      expect(page1.body.items.map((c: { id: string }) => c.id)).toEqual([b.id]);
      expect(page1.body.nextCursor).toEqual(expect.any(String));

      const page2 = await get(
        `/codes?kind=CAMPAIGN&q=${encodeURIComponent(`${P} list`)}&limit=1&cursor=${page1.body.nextCursor}`,
      ).expect(200);
      expect(page2.body.items.map((c: { id: string }) => c.id)).toEqual([a.id]);
      expect(page2.body.nextCursor).toBeNull();

      const owner = await fx.talent("Searchable Owner");
      const personal = await fx.personalCode(owner.id, nextCode());
      const byOwner = await get(
        `/codes?kind=PERSONAL&q=${encodeURIComponent(owner.email!)}`,
      ).expect(200);
      expect(byOwner.body.items).toHaveLength(1);
      expect(byOwner.body.items[0]).toMatchObject({
        id: personal.id,
        ownerUserId: owner.id,
        ownerName: "Searchable Owner",
      });
    });

    it("edits a campaign code; a personal code takes only status and maxUses", async () => {
      const c = await campaign();
      const edited = await patch(`/codes/${c.id}`, {
        label: "Renamed",
        maxUses: 50,
        expiresAt: "2027-01-31T00:00:00.000Z",
      }).expect(200);
      expect(edited.body).toMatchObject({
        label: "Renamed",
        maxUses: 50,
        expiresAt: "2027-01-31T00:00:00.000Z",
      });

      const owner = await fx.talent();
      const personal = await fx.personalCode(owner.id, nextCode());
      await patch(`/codes/${personal.id}`, { label: "No" }).expect(400);
      const paused = await patch(`/codes/${personal.id}`, {
        status: "PAUSED",
        maxUses: 9,
      }).expect(200);
      expect(paused.body).toMatchObject({ status: "PAUSED", maxUses: 9 });
      expect(
        await auditRows("admin.referral_code_update", personal.id),
      ).toHaveLength(1); // the refused edit wrote nothing
      await patch(`/codes/unknown-id`, { status: "PAUSED" }).expect(404);
    });

    it("refuses 409 REFERRAL_CODE_REVOKED for a status change out of REVOKED or to REVOKED", async () => {
      const c = await campaign();
      const toRevoked = await patch(`/codes/${c.id}`, {
        status: "REVOKED",
      }).expect(409);
      expect(toRevoked.body.code).toBe("REFERRAL_CODE_REVOKED");
      expect(
        (await prisma.referralCode.findUniqueOrThrow({ where: { id: c.id } }))
          .status,
      ).toBe("ACTIVE");

      await post(`/codes/${c.id}/revoke`, {
        suspendUsers: false,
        reason: "Campaign over",
      }).expect(200);
      for (const status of ["ACTIVE", "PAUSED", "REVOKED"]) {
        const res = await patch(`/codes/${c.id}`, { status }).expect(409);
        expect(res.body.code).toBe("REFERRAL_CODE_REVOKED");
      }
      const after = await prisma.referralCode.findUniqueOrThrow({
        where: { id: c.id },
      });
      expect(after.status).toBe("REVOKED");
      // A label fix on a revoked code is still fine.
      await patch(`/codes/${c.id}`, { label: "Old campaign" }).expect(200);
    });

    it("reads one code in the list item's shape, and 404s an unknown id", async () => {
      const owner = await fx.talent("Mona Adel");
      const code = await fx.personalCode(owner.id, nextCode());
      await joiner(code, { qualified: true });
      await joiner(code, { flagged: true });

      const one = await get(`/codes/${code.id}`).expect(200);
      const listed = await get(
        `/codes?q=${encodeURIComponent(code.code)}`,
      ).expect(200);
      expect(one.body).toEqual(listed.body.items[0]);
      expect(one.body).toMatchObject({
        id: code.id,
        kind: "PERSONAL",
        ownerUserId: owner.id,
        usesCount: 2,
        qualifiedCount: 1,
        flaggedCount: 1,
      });

      const c = await campaign({ partnerName: "AUC" });
      const campaignOne = await get(`/codes/${c.id}`).expect(200);
      expect(campaignOne.body).toEqual(c);
      // A read, like the list: nothing audited beyond the create.
      expect(
        await prisma.auditLog.count({
          where: { actorId: admin.id, subjectId: c.id },
        }),
      ).toBe(1);

      const missing = await get(`/codes/unknown-id`).expect(404);
      expect(missing.body.code).toBe("NOT_FOUND");
      await request(server())
        .get(`${BASE}/codes/${code.id}`)
        .set("Authorization", await fx.bearer(owner))
        .expect(403);
    });

    it("lists a code's redemptions with qualified, flagged and suspended", async () => {
      const owner = await fx.talent();
      const code = await fx.personalCode(owner.id, nextCode());
      const q = await joiner(code, { qualified: true });
      const f = await joiner(code, { flagged: true });
      const s = await joiner(code, { suspended: true });

      const res = await get(`/codes/${code.id}/redemptions`).expect(200);
      expect(res.body.nextCursor).toBeNull();
      // It shows emails: every read is audited, like the per-user view.
      expect(
        await auditRows("admin.referral_redemptions_viewed", code.id),
      ).toHaveLength(1);
      const byUser = new Map(
        res.body.items.map((r: { userId: string }) => [r.userId, r]),
      );
      expect(byUser.get(q.id)).toMatchObject({
        userName: "Omar Ali",
        email: q.email,
        qualifiedAt: expect.any(String),
        flagged: false,
        suspended: false,
      });
      expect(byUser.get(f.id)).toMatchObject({ flagged: true });
      expect(byUser.get(s.id)).toMatchObject({ suspended: true });

      const listed = await get(
        `/codes?q=${encodeURIComponent(code.code)}`,
      ).expect(200);
      expect(listed.body.items[0]).toMatchObject({
        usesCount: 3,
        qualifiedCount: 1,
        flaggedCount: 1,
      });
    });
  });

  describe("revoke", () => {
    it("revokes and suspends everyone who joined through the code", async () => {
      const owner = await fx.talent();
      const code = await fx.personalCode(owner.id, nextCode());
      const a = await joiner(code);
      const b = await joiner(code, { qualified: true });
      const already = await joiner(code, { suspended: true });

      const res = await post(`/codes/${code.id}/revoke`, {
        suspendUsers: true,
        reason: "Fake accounts from one device",
      }).expect(200);
      expect(res.body.code.status).toBe("REVOKED");
      expect(res.body.suspended).toBe(2);
      expect(res.body.remaining).toBe(0);

      for (const u of [a, b]) {
        const row = await prisma.user.findUniqueOrThrow({
          where: { id: u.id },
        });
        expect(row.suspendedAt).not.toBeNull();
        expect(row.suspendedBy).toBe(admin.id);
        expect(row.suspensionReason).toBe("Fake accounts from one device");
        expect(await auditRows("admin.user_suspend", u.id)).toHaveLength(1);
      }
      const kept = await prisma.user.findUniqueOrThrow({
        where: { id: already.id },
      });
      expect(kept.suspensionReason).toBe("earlier");
      expect(await auditRows("admin.user_suspend", already.id)).toHaveLength(0);
      expect(
        await auditRows("admin.referral_code_revoke", code.id),
      ).toHaveLength(1);
      // The owner is untouched.
      const ownerRow = await prisma.user.findUniqueOrThrow({
        where: { id: owner.id },
      });
      expect(ownerRow.suspendedAt).toBeNull();

      const check = await request(server())
        .get(`/v1/referrals/${code.code}`)
        .expect(200);
      expect(check.body).toMatchObject({ valid: false, reason: "REVOKED" });
    });

    it("revokes without suspending anyone when suspendUsers is false", async () => {
      const c = await campaign();
      const joined = await joiner({ id: c.id, ownerUserId: null });
      const res = await post(`/codes/${c.id}/revoke`, {
        suspendUsers: false,
        reason: "Campaign over",
      }).expect(200);
      expect(res.body).toMatchObject({
        code: { status: "REVOKED" },
        suspended: 0,
        remaining: 0,
      });
      const row = await prisma.user.findUniqueOrThrow({
        where: { id: joined.id },
      });
      expect(row.suspendedAt).toBeNull();
    });

    it("suspends in capped batches, oldest first; calling again continues", async () => {
      const actions = ctx.app.get(AdminReferralActionsService);
      const c = await campaign();
      const ref = { id: c.id, ownerUserId: null };
      const first = await joiner(ref);
      const second = await joiner(ref);
      const third = await joiner(ref);
      const input = { suspendUsers: true, reason: "Bulk fake sign-ups" };

      const one = await actions.revoke(c.id, admin.id, input, {}, 2);
      expect(one).toMatchObject({ suspended: 2, remaining: 1 });
      expect(one.code.status).toBe("REVOKED");
      const suspendedIds = async () =>
        (
          await prisma.user.findMany({
            where: {
              id: { in: [first.id, second.id, third.id] },
              suspendedAt: { not: null },
            },
            select: { id: true },
          })
        ).map((u) => u.id);
      expect((await suspendedIds()).sort()).toEqual(
        [first.id, second.id].sort(),
      );

      // Again on the REVOKED code: the rest.
      const res = await post(`/codes/${c.id}/revoke`, input).expect(200);
      expect(res.body).toMatchObject({ suspended: 1, remaining: 0 });
      expect(await suspendedIds()).toHaveLength(3);
      for (const u of [first, second, third]) {
        expect(await auditRows("admin.user_suspend", u.id)).toHaveLength(1);
      }
    });

    it("writes each user's suspension audit row right after it, even if a later one fails", async () => {
      const c = await campaign();
      const ref = { id: c.id, ownerUserId: null };
      const ok = await joiner(ref);
      const boom = await joiner(ref);
      const users = ctx.app.get(AdminUsersService);
      const real = users.suspend.bind(users);
      const spy = jest
        .spyOn(users, "suspend")
        .mockImplementation(async (userId, ...rest) => {
          if (userId === boom.id) throw new Error("database went away");
          return real(userId, ...rest);
        });
      try {
        await post(`/codes/${c.id}/revoke`, {
          suspendUsers: true,
          reason: "Bulk fake sign-ups",
        }).expect(500);
      } finally {
        spy.mockRestore();
      }
      expect(await auditRows("admin.user_suspend", ok.id)).toHaveLength(1);
      expect(await auditRows("admin.user_suspend", boom.id)).toHaveLength(0);
    });

    it("needs a reason", async () => {
      const c = await campaign();
      await post(`/codes/${c.id}/revoke`, { suspendUsers: true }).expect(400);
      await post(`/codes/missing/revoke`, {
        suspendUsers: false,
        reason: "gone",
      }).expect(404);
    });
  });

  describe("seat grants", () => {
    it("adds seats to one talent, creating their code if missing", async () => {
      const talent = await fx.talent();
      const res = await post("/seat-grants", {
        userId: talent.id,
        seats: 3,
      }).expect(200);
      expect(res.body).toEqual({ codesUpdated: 1 });
      const code = await prisma.referralCode.findUniqueOrThrow({
        where: { ownerUserId: talent.id },
      });
      expect(code.maxUses).toBe(8);
      expect(
        await auditRows("admin.referral_seat_grant", talent.id),
      ).toHaveLength(1);
    });

    it("needs exactly one target and a talent", async () => {
      const talent = await fx.talent();
      await post("/seat-grants", { seats: 2 }).expect(400);
      await post("/seat-grants", {
        userId: talent.id,
        allTalents: true,
        seats: 2,
      }).expect(400);
      await post("/seat-grants", { userId: talent.id, seats: 51 }).expect(400);
      const producer = await fx.newSignup({ role: "PRODUCER" });
      await post("/seat-grants", { userId: producer.id, seats: 2 }).expect(400);
      await post("/seat-grants", { userId: "nobody", seats: 2 }).expect(404);
    });

    it("adds seats to every talent's code, backfilling missing codes", async () => {
      const startedAt = new Date();
      const withCode = await fx.talent();
      const code = await fx.personalCode(withCode.id, nextCode());
      const without = await fx.talent();
      try {
        const res = await post("/seat-grants", {
          allTalents: true,
          seats: 2,
        }).expect(200);
        expect(res.body.codesUpdated).toBeGreaterThanOrEqual(2);
        expect(
          (
            await prisma.referralCode.findUniqueOrThrow({
              where: { id: code.id },
            })
          ).maxUses,
        ).toBe(7);
        expect(
          (
            await prisma.referralCode.findUniqueOrThrow({
              where: { ownerUserId: without.id },
            })
          ).maxUses,
        ).toBe(7);
      } finally {
        // Leave other suites' talents as they were: drop the codes this
        // grant backfilled for them (they have no redemptions yet).
        await prisma.referralCode.deleteMany({
          where: {
            kind: "PERSONAL",
            createdAt: { gte: startedAt },
            redemptions: { none: {} },
            NOT: { owner: { is: { email: { startsWith: PREFIX } } } },
          },
        });
      }
    });
  });

  describe("seat grants to all talents, in batches", () => {
    it("creates every missing code in batches and grants them all", async () => {
      const startedAt = new Date();
      const talents = await Promise.all(
        Array.from({ length: 25 }, (_, i) => fx.talent(`Batch Talent ${i}`)),
      );
      const minor = await fx.talent("Young Talent", { isMinor: true });
      try {
        const res = await post("/seat-grants", {
          allTalents: true,
          seats: 1,
        }).expect(200);
        expect(res.body.codesUpdated).toBeGreaterThanOrEqual(25);
        const codes = await prisma.referralCode.findMany({
          where: { ownerUserId: { in: talents.map((t) => t.id) } },
        });
        expect(codes).toHaveLength(25);
        for (const code of codes) expect(code.maxUses).toBe(6);
        expect(
          await prisma.referralCode.findUnique({
            where: { ownerUserId: minor.id },
          }),
        ).toBeNull();
      } finally {
        await prisma.referralCode.deleteMany({
          where: {
            kind: "PERSONAL",
            createdAt: { gte: startedAt },
            redemptions: { none: {} },
            NOT: { owner: { is: { email: { startsWith: PREFIX } } } },
          },
        });
      }
    });
  });

  describe("user view", () => {
    it("shows the user's code, who brought them and whom they brought", async () => {
      const inviter = await fx.talent("Mona Hassan");
      const inviterCode = await fx.personalCode(inviter.id, nextCode());
      const user = await joiner(inviterCode);
      const userCode = await fx.personalCode(user.id, nextCode());
      const invitee = await joiner(userCode, { qualified: true });

      const res = await get(`/users/${user.id}`).expect(200);
      expect(res.body.code).toMatchObject({
        id: userCode.id,
        kind: "PERSONAL",
        usesCount: 1,
        qualifiedCount: 1,
      });
      expect(res.body.referredBy).toEqual({
        userId: inviter.id,
        name: "Mona Hassan",
        codeId: inviterCode.id,
        kind: "PERSONAL",
      });
      expect(res.body.invitees).toHaveLength(1);
      expect(res.body.invitees[0]).toMatchObject({
        userId: invitee.id,
        qualifiedAt: expect.any(String),
      });
      expect(
        await auditRows("admin.referral_user_viewed", user.id),
      ).toHaveLength(1);

      const campaignJoin = await campaign({ partnerName: "Nile Partners" });
      const viaCampaign = await joiner({
        id: campaignJoin.id,
        ownerUserId: null,
      });
      const res2 = await get(`/users/${viaCampaign.id}`).expect(200);
      expect(res2.body).toEqual({
        code: null,
        referredBy: {
          userId: null,
          name: "Nile Partners",
          codeId: campaignJoin.id,
          kind: "CAMPAIGN",
        },
        invitees: [],
      });
      await get(`/users/nobody`).expect(404);
    });
  });
});
