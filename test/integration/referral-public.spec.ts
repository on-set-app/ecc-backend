import request from "supertest";

import {
  CLIENT_IP_HEADER,
  PROXY_SECRET_HEADER,
} from "../../src/common/middleware/client-ip.middleware";
import { AppConfigService } from "../../src/config/config.service";
import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { REFERRAL_CHECK_INVALID_PER_HOUR } from "../../src/modules/referral/referral.constants";
import { ReferralFixtures, TALENT_PROFILE_BODY } from "../helpers/referral";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// Talent referral program — the read doors (contract §2, §3, §5) and the
// POST /talents/me safety net + personal code on profile create (§4, §1).
// =============================================================================

const PROXY_SECRET = "referral-public-proxy-secret-0123456789";
const PREFIX = `refpub-${process.pid}-`;
// TEST-NET-2: every IPv4 this suite uses, one per test.
const IP_PREFIX = "198.51.100.";
const CAMPAIGN = `PUBCAMP${process.pid}`;

describe("integration — referral program read doors", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let fx: ReferralFixtures;
  let ipSeq = 0;
  let ip: string;
  const server = () => ctx.app.getHttpServer();

  beforeAll(async () => {
    const config = AppConfigService.fromProcessEnv({
      ...process.env,
      PROXY_SHARED_SECRET: PROXY_SECRET,
    });
    ctx = await createTestApp((b) =>
      b.overrideProvider(AppConfigService).useValue(config),
    );
    prisma = ctx.app.get(PrismaService);
    fx = new ReferralFixtures(prisma, ctx, PREFIX);
    await fx.sweep([CAMPAIGN]);
  });

  afterAll(async () => {
    await fx.sweep([CAMPAIGN]);
    await prisma.authRateLimit.deleteMany({
      where: { key: { contains: `:${IP_PREFIX}` } },
    });
    await ctx.close();
  });

  beforeEach(async () => {
    ip = `${IP_PREFIX}${++ipSeq}`;
    await fx.resetSwitch();
  });

  const get = (path: string, from = ip) =>
    request(server())
      .get(path)
      .set(CLIENT_IP_HEADER, from)
      .set(PROXY_SECRET_HEADER, PROXY_SECRET);

  describe("GET /v1/public/signup-config", () => {
    it("answers the defaults (switch off) with no row, anonymously, cacheable", async () => {
      const res = await get("/v1/public/signup-config").expect(200);
      expect(res.body).toEqual({
        talentReferralRequired: false,
        referralsPaused: false,
        referralsPausedMessage: null,
      });
      expect(res.headers["cache-control"]).toBe("public, max-age=60");
    });

    it("answers the stored switch", async () => {
      const message = { en: "Back soon", ar: "راجعين قريب" };
      await fx.setSwitch({
        talentReferralRequired: true,
        referralsPaused: true,
        referralsPausedMessage: message,
      });
      const res = await get("/v1/public/signup-config").expect(200);
      expect(res.body).toEqual({
        talentReferralRequired: true,
        referralsPaused: true,
        referralsPausedMessage: message,
      });
    });
  });

  describe("GET /v1/referrals/:code", () => {
    it("describes a valid personal code without reserving a seat", async () => {
      const owner = await fx.talent("Mona Hassan");
      const code = await fx.personalCode(owner.id, `PUB${process.pid}A`);
      const res = await get(
        `/v1/referrals/onset-${code.code.toLowerCase()}`,
      ).expect(200);
      expect(res.body).toEqual({
        valid: true,
        code: code.code,
        displayCode: `ONSET-${code.code}`,
        kind: "PERSONAL",
        inviterFirstName: "Mona",
        inviterPhotoUrl: null,
        partnerName: null,
      });
      const after = await prisma.referralCode.findUniqueOrThrow({
        where: { id: code.id },
      });
      expect(after.usesCount).toBe(0);
    });

    it("describes a campaign code with its partner and no inviter", async () => {
      await prisma.referralCode.create({
        data: {
          code: CAMPAIGN,
          kind: "CAMPAIGN",
          label: "Theatre",
          partnerName: "AUC Theatre",
          maxUses: 10,
        },
      });
      const res = await get(`/v1/referrals/${CAMPAIGN}`).expect(200);
      expect(res.body).toMatchObject({
        valid: true,
        kind: "CAMPAIGN",
        inviterFirstName: null,
        inviterPhotoUrl: null,
        partnerName: "AUC Theatre",
      });
    });

    it("gives the reason a code cannot be used", async () => {
      const owner = await fx.talent();
      const base = `PUB${process.pid}`;
      await fx.personalCode(owner.id, `${base}U`, { usesCount: 5 });
      const other = await fx.talent();
      await fx.personalCode(other.id, `${base}E`, {
        expiresAt: new Date(Date.now() - 1000),
      });
      const third = await fx.talent();
      await fx.personalCode(third.id, `${base}R`, { status: "REVOKED" });
      const suspended = await fx.talent();
      await prisma.user.update({
        where: { id: suspended.id },
        data: { suspendedAt: new Date() },
      });
      await fx.personalCode(suspended.id, `${base}S`);

      const reason = async (c: string) =>
        (await get(`/v1/referrals/${c}`).expect(200)).body;
      expect(await reason("NOSUCHCODE")).toEqual({
        valid: false,
        reason: "NOT_FOUND",
      });
      expect(await reason(`${base}U`)).toEqual({
        valid: false,
        reason: "USED_UP",
      });
      expect(await reason(`${base}E`)).toEqual({
        valid: false,
        reason: "EXPIRED",
      });
      expect(await reason(`${base}R`)).toEqual({
        valid: false,
        reason: "REVOKED",
      });
      expect(await reason(`${base}S`)).toEqual({
        valid: false,
        reason: "REVOKED",
      });
    });

    it("reads a personal code as REVOKED when its owner holds no live adult talent profile", async () => {
      const base = `PUB${process.pid}N`;
      // A fresh sign-up: TALENT, unconfirmed, no profile.
      const signup = await fx.newSignup();
      await fx.personalCode(signup.id, `${base}1`);
      const gone = await fx.talent();
      await prisma.talentProfile.update({
        where: { userId: gone.id },
        data: { deletedAt: new Date() },
      });
      await fx.personalCode(gone.id, `${base}2`);
      const minor = await fx.talent("Young Talent", { isMinor: true });
      await fx.personalCode(minor.id, `${base}3`);
      const producer = await fx.newSignup({
        role: "PRODUCER",
        roleConfirmedAt: new Date(),
      });
      await fx.personalCode(producer.id, `${base}4`);
      for (const suffix of ["1", "2", "3", "4"]) {
        const res = await get(`/v1/referrals/${base}${suffix}`).expect(200);
        expect(res.body).toEqual({ valid: false, reason: "REVOKED" });
      }
    });

    it.each([
      [
        "visibility APPLICATIONS_ONLY",
        "A",
        { visibility: "APPLICATIONS_ONLY" },
      ],
      ["visibility HIDDEN", "H", { visibility: "HIDDEN" }],
      ["hidden by a moderator", "M", { hiddenAt: new Date() }],
    ] as const)(
      "shows no inviter name or photo when the owner's profile is not public (%s)",
      async (_label, suffix, over) => {
        const owner = await fx.talent("Mona Hassan", over);
        const code = await fx.personalCode(
          owner.id,
          `PUB${process.pid}V${suffix}`,
        );
        const res = await get(`/v1/referrals/${code.code}`).expect(200);
        expect(res.body).toMatchObject({
          valid: true,
          kind: "PERSONAL",
          inviterFirstName: null,
          inviterPhotoUrl: null,
        });
      },
    );

    it("answers PAUSED with the message while referrals are paused", async () => {
      const owner = await fx.talent();
      const code = await fx.personalCode(owner.id, `PUB${process.pid}P`);
      const message = { en: "Paused", ar: "متوقفين شوية" };
      await fx.setSwitch({
        referralsPaused: true,
        referralsPausedMessage: message,
      });
      const res = await get(`/v1/referrals/${code.code}`).expect(200);
      expect(res.body).toEqual({
        valid: false,
        reason: "PAUSED",
        pausedMessage: message,
      });
    });

    it(`refuses after ${REFERRAL_CHECK_INVALID_PER_HOUR} invalid results per IP, valid codes included`, async () => {
      const owner = await fx.talent();
      const code = await fx.personalCode(owner.id, `PUB${process.pid}L`);
      // Valid checks are not counted.
      for (let i = 0; i < 3; i += 1) {
        await get(`/v1/referrals/${code.code}`).expect(200);
      }
      for (let i = 0; i < REFERRAL_CHECK_INVALID_PER_HOUR; i += 1) {
        await get(`/v1/referrals/WRONG${i}`).expect(200);
      }
      const limited = await get(`/v1/referrals/WRONGX`).expect(429);
      expect(limited.body.code).toBe("OTP_TOO_MANY_ATTEMPTS");
      expect(limited.body.params.retryAfterSeconds).toBeGreaterThan(0);
      await get(`/v1/referrals/${code.code}`).expect(429);
      // Another IP is unaffected.
      await get(`/v1/referrals/${code.code}`, `${IP_PREFIX}250`).expect(200);
    });

    it("counts per X-Device-Id across IPs", async () => {
      const device = `${PREFIX}device-1`;
      for (let i = 0; i < REFERRAL_CHECK_INVALID_PER_HOUR; i += 1) {
        await get(`/v1/referrals/BAD${i}`, `${IP_PREFIX}${200 + i}`)
          .set("X-Device-Id", device)
          .expect(200);
      }
      await get(`/v1/referrals/BADX`, `${IP_PREFIX}240`)
        .set("X-Device-Id", device)
        .expect(429);
    });
  });

  describe("GET /v1/me/referrals", () => {
    it("creates the personal code on first call and lists invitees newest first", async () => {
      const owner = await fx.talent("Mona Hassan");
      const bearer = await fx.bearer(owner);
      const first = await get("/v1/me/referrals")
        .set("Authorization", bearer)
        .expect(200);
      expect(first.body).toMatchObject({
        status: "ACTIVE",
        seatsTotal: 5,
        seatsUsed: 0,
        seatsLeft: 5,
        seatsCap: 20,
        qualifiedCount: 0,
        foundingTalent: false,
        invitees: [],
      });
      expect(first.body.code).toMatch(/^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/);
      expect(first.body.displayCode).toBe(`ONSET-${first.body.code}`);
      expect(first.body.link).toBe(`https://on-set.app/i/${first.body.code}`);

      // Same code on the next call.
      const code = await prisma.referralCode.findUniqueOrThrow({
        where: { ownerUserId: owner.id },
      });
      expect(code.code).toBe(first.body.code);

      const joined = await fx.newSignup({ fullName: "Omar Khaled" });
      const done = await fx.talent("Sara Adel");
      const verified = await fx.talent("Nour Samy");
      const at = (s: number) => new Date(Date.now() - s * 1000);
      await prisma.referralRedemption.createMany({
        data: [
          { codeId: code.id, userId: joined.id, createdAt: at(30) },
          { codeId: code.id, userId: done.id, createdAt: at(20) },
          {
            codeId: code.id,
            userId: verified.id,
            createdAt: at(10),
            qualifiedAt: new Date(),
          },
        ],
      });
      await prisma.referralCode.update({
        where: { id: code.id },
        data: { usesCount: 3 },
      });

      const res = await get("/v1/me/referrals")
        .set("Authorization", bearer)
        .expect(200);
      expect(res.body).toMatchObject({
        seatsUsed: 3,
        seatsLeft: 2,
        qualifiedCount: 1,
      });
      expect(
        res.body.invitees.map((i: { firstName: string; status: string }) => [
          i.firstName,
          i.status,
        ]),
      ).toEqual([
        ["Nour", "VERIFIED"],
        ["Sara", "PROFILE_DONE"],
        ["Omar", "JOINED"],
      ]);
    });

    // UX phase B1: an account with no type yet is told to choose one.
    it.each([
      [
        "an unconfirmed sign-up with no talent profile",
        "ACCOUNT_TYPE_REQUIRED",
        "signup",
      ],
      ["a talent whose profile was deleted", "FORBIDDEN", "deleted"],
      ["a minor", "FORBIDDEN", "minor"],
    ] as const)(
      "refuses %s with 403 %s and makes no code",
      async (_label, code, kind) => {
        const user =
          kind === "signup"
            ? await fx.newSignup()
            : kind === "minor"
              ? await fx.talent("Young Talent", { isMinor: true })
              : await fx.talent();
        if (kind === "deleted") {
          await prisma.talentProfile.update({
            where: { userId: user.id },
            data: { deletedAt: new Date() },
          });
        }
        const res = await get("/v1/me/referrals")
          .set("Authorization", await fx.bearer(user))
          .expect(403);
        expect(res.body.code).toBe(code);
        expect(
          await prisma.referralCode.findUnique({
            where: { ownerUserId: user.id },
          }),
        ).toBeNull();
      },
    );

    it("records the install ids the owner sends, newest first, the last 10", async () => {
      const owner = await fx.talent();
      const bearer = await fx.bearer(owner);
      const open = (device: string) =>
        get("/v1/me/referrals")
          .set("Authorization", bearer)
          .set("X-Device-Id", device)
          .expect(200);
      await open("install-a");
      await open("install-a");
      await open("install-b");
      await open("install-a");
      const ids = async () =>
        (
          await prisma.referralCode.findUniqueOrThrow({
            where: { ownerUserId: owner.id },
          })
        ).ownerDeviceIds;
      expect(await ids()).toEqual(["install-a", "install-b"]);
      for (let i = 0; i < 12; i += 1) await open(`install-${i}`);
      const kept = await ids();
      expect(kept).toHaveLength(10);
      expect(kept[0]).toBe("install-11");
      expect(kept).not.toContain("install-a");
      // No header: nothing recorded, nothing lost.
      await get("/v1/me/referrals").set("Authorization", bearer).expect(200);
      expect(await ids()).toEqual(kept);
    });

    it("is talent only", async () => {
      const producer = await prisma.user.create({
        data: {
          email: fx.email(),
          role: "PRODUCER",
          roleConfirmedAt: new Date(),
        },
      });
      await get("/v1/me/referrals")
        .set("Authorization", await fx.bearer(producer))
        .expect(403);
      await get("/v1/me/referrals").expect(401);
    });
  });

  describe("POST /v1/talents/me", () => {
    const create = (bearer: string) =>
      request(server())
        .post("/v1/talents/me")
        .set(CLIENT_IP_HEADER, ip)
        .set(PROXY_SECRET_HEADER, PROXY_SECRET)
        .set("Authorization", bearer)
        .send(TALENT_PROFILE_BODY);

    it("gives the new talent a personal code (switch off)", async () => {
      const user = await fx.newSignup({ roleConfirmedAt: new Date() });
      await create(await fx.bearer(user)).expect(201);
      const code = await prisma.referralCode.findUnique({
        where: { ownerUserId: user.id },
      });
      expect(code).toMatchObject({
        kind: "PERSONAL",
        maxUses: 5,
        usesCount: 0,
      });
    });

    it("refuses REFERRAL_CODE_REQUIRED with the switch on and no redemption", async () => {
      await fx.setSwitch({ talentReferralRequired: true });
      const user = await fx.newSignup({ roleConfirmedAt: new Date() });
      const res = await create(await fx.bearer(user)).expect(400);
      expect(res.body.code).toBe("REFERRAL_CODE_REQUIRED");
      expect(
        await prisma.talentProfile.findUnique({ where: { userId: user.id } }),
      ).toBeNull();
    });

    it("never strands a talent confirmed before the switch went on", async () => {
      const user = await fx.newSignup({
        roleConfirmedAt: new Date(Date.now() - 60_000),
      });
      await fx.setSwitch({ talentReferralRequired: true });
      await create(await fx.bearer(user)).expect(201);
    });

    it("refuses a talent confirmed at or after the switch went on", async () => {
      const since = new Date(Date.now() - 60_000);
      await fx.setSwitch({
        talentReferralRequired: true,
        talentReferralRequiredSince: since.toISOString(),
      });
      const user = await fx.newSignup({ roleConfirmedAt: since });
      const res = await create(await fx.bearer(user)).expect(400);
      expect(res.body.code).toBe("REFERRAL_CODE_REQUIRED");
    });

    it("lets a redeemed user create the profile with the switch on", async () => {
      await fx.setSwitch({ talentReferralRequired: true });
      const owner = await fx.talent();
      const code = await fx.personalCode(owner.id, `PUB${process.pid}T`, {
        usesCount: 1,
      });
      const user = await fx.newSignup({ roleConfirmedAt: new Date() });
      await prisma.referralRedemption.create({
        data: { codeId: code.id, userId: user.id, inviterUserId: owner.id },
      });
      await create(await fx.bearer(user)).expect(201);
    });

    it("never refuses an existing talent (profile exists answer stays)", async () => {
      await fx.setSwitch({ talentReferralRequired: true });
      const talent = await fx.talent();
      const res = await create(await fx.bearer(talent)).expect(409);
      expect(res.body.code).toBe("TALENT_PROFILE_EXISTS");
    });
  });
});
