// =============================================================================
// Update 5 — deleting an account: the confirmation, the 30-day window (the
// hold, the day-7 release of offers and applications, the erase at day 30),
// the restore through every door, full or partial, and the erase job. Real Postgres, real guards
// and listeners; Apple and Google are faked with local keys (nothing leaves
// the machine), and the erase runs only here, against the test database.
// =============================================================================
import request from "supertest";

import type { TokenPair } from "@shared";

import {
  CLIENT_IP_HEADER,
  PROXY_SECRET_HEADER,
} from "../../src/common/middleware/client-ip.middleware";
import { AppConfigService } from "../../src/config/config.service";
import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { PasswordHasher } from "../../src/modules/auth/password/password-hasher";
import { JWKS_FETCHER } from "../../src/modules/auth/social/jwks.port";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { DeviceTokenRepository } from "../../src/modules/push/device-token.repository";
import { AccountErasureService } from "../../src/modules/users/account-erasure.service";
import { AccountReleaseService } from "../../src/modules/users/account-release.service";
import {
  appleToken,
  googleToken,
  makeSigningKey,
  StubJwksFetcher,
  TEST_APPLE_CLIENT_ID,
  TEST_GOOGLE_CLIENT_ID,
  type SigningKey,
} from "../helpers/social-tokens";
import { createTestApp, type TestApp } from "../helpers/test-app";

const PREFIX = `acct-del-${process.pid}-`;
const PROXY_SECRET = "account-deletion-proxy-secret-0123456789ab";
const IP = "198.51.100.77";
const PASSWORD = "Pass-word-123";
const DAY_MS = 24 * 60 * 60 * 1000;

interface Person {
  userId: string;
  email: string;
  token: string;
  profileId: string;
}

/** Rows in the order of `ids` (createdAt can tie within one millisecond). */
function byIds<T extends { id: string }>(rows: T[], ids: string[]): T[] {
  return [...rows].sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
}

interface World {
  producer: Person;
  talent: Person;
  other: Person;
  projectId: string;
  roleId: string;
  role2Id: string;
  submittedId: string;
  shortlistedId: string;
  threadId: string;
  issuedId: string;
  acceptedId: string;
  acceptedThreadId: string;
}

describe("integration — account deletion with a 30-day window (Update 5)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let tokens: TokenService;
  let hasher: PasswordHasher;
  let config: AppConfigService;
  let erasure: AccountErasureService;
  let release: AccountReleaseService;
  let appleKey: SigningKey;
  let googleKey: SigningKey;
  let otherKey: SigningKey;
  let passwordHash: string;
  let seq = 0;

  const server = () => ctx.app.getHttpServer();
  const auth = (p: Person) => `Bearer ${p.token}`;

  function switches(s: { requireReauth?: boolean; erasureEnabled?: boolean }) {
    jest.spyOn(config, "accountDeletion", "get").mockReturnValue({
      requireReauth: s.requireReauth ?? false,
      erasureEnabled: s.erasureEnabled ?? false,
    });
  }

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

  const settle = () => new Promise((r) => setTimeout(r, 300));

  async function person(
    role: "TALENT" | "PRODUCER",
    opts: {
      password?: boolean;
      identities?: Array<{ provider: "APPLE" | "GOOGLE"; subject: string }>;
    } = {},
  ): Promise<Person> {
    seq += 1;
    const email = `${PREFIX}${role.toLowerCase()}-${seq}@example.com`;
    const user = await prisma.user.create({
      data: {
        email,
        emailVerifiedAt: new Date(),
        role,
        roleConfirmedAt: new Date(),
        locale: "en",
        passwordHash: opts.password === false ? null : passwordHash,
        authIdentities: opts.identities
          ? {
              create: opts.identities.map((i) => ({
                provider: i.provider,
                subject: i.subject,
                email,
                emailVerified: true,
              })),
            }
          : undefined,
      },
    });
    const profileId =
      role === "TALENT"
        ? (
            await prisma.talentProfile.create({
              data: {
                userId: user.id,
                displayName: `Talent ${seq}`,
                dob: new Date("1994-03-03T00:00:00.000Z"),
                gender: "FEMALE",
                city: "Cairo",
                governorate: "Cairo",
                categories: ["ACTOR"],
                languages: [],
                dialects: [],
                skills: [],
              },
            })
          ).id
        : (
            await prisma.producerProfile.create({
              data: {
                userId: user.id,
                companyName: `Studio ${seq}`,
                companyType: "PRODUCTION_HOUSE",
                city: "Cairo",
                governorate: "Cairo",
                verified: true,
              },
            })
          ).id;
    const pair = await tokens.issuePair({ userId: user.id, role });
    return { userId: user.id, email, token: pair.accessToken, profileId };
  }

  async function role(projectId: string, title: string): Promise<string> {
    return (
      await prisma.role.create({
        data: {
          projectId,
          title,
          category: "ACTOR",
          requiredSkills: [],
          dialects: [],
          payStatus: "PAID",
          payAmountEgp: 5000,
          description: "A role with enough words to pass validation.",
        },
      })
    ).id;
  }

  /**
   * A producer's live project with two roles; the talent applied to one and
   * is shortlisted with an open offer on the other; another talent holds a
   * confirmed day on the first.
   */
  async function seed(
    talentOpts: Parameters<typeof person>[1] = {},
  ): Promise<World> {
    const producer = await person("PRODUCER");
    const talent = await person("TALENT", talentOpts);
    const other = await person("TALENT");
    const project = await prisma.project.create({
      data: {
        producerId: producer.profileId,
        title: "Cairo Nights",
        type: "FILM",
        description: "A long enough description to satisfy the schema.",
        city: "Cairo",
        governorate: "Cairo",
        status: "PUBLISHED",
        firstPublishedAt: new Date(),
        shootStart: new Date("2027-06-15T00:00:00.000Z"),
        shootEnd: new Date("2027-06-30T00:00:00.000Z"),
      },
    });
    const roleId = await role(project.id, "Lead");
    const role2Id = await role(project.id, "Friend");
    const submitted = await prisma.application.create({
      data: { roleId, talentId: talent.profileId, selectedMediaIds: [] },
    });
    const shortlisted = await prisma.application.create({
      data: {
        roleId: role2Id,
        talentId: talent.profileId,
        selectedMediaIds: [],
        status: "SHORTLISTED",
      },
    });
    const thread = await prisma.thread.create({
      data: {
        applicationId: shortlisted.id,
        talentId: talent.profileId,
        producerId: producer.profileId,
        conversationStatus: "PENDING",
      },
    });
    const issued = await prisma.booking.create({
      data: {
        applicationId: shortlisted.id,
        roleId: role2Id,
        talentId: talent.profileId,
        producerId: producer.profileId,
        status: "ISSUED",
        agreedPayStatus: "PAID",
      },
    });
    const booked = await prisma.application.create({
      data: {
        roleId,
        talentId: other.profileId,
        selectedMediaIds: [],
        status: "BOOKED",
      },
    });
    const acceptedThread = await prisma.thread.create({
      data: {
        applicationId: booked.id,
        talentId: other.profileId,
        producerId: producer.profileId,
        conversationStatus: "CONFIRMED",
      },
    });
    const accepted = await prisma.booking.create({
      data: {
        applicationId: booked.id,
        roleId,
        talentId: other.profileId,
        producerId: producer.profileId,
        status: "ACCEPTED",
        agreedPayStatus: "PAID",
        acceptedAt: new Date(),
      },
    });
    return {
      producer,
      talent,
      other,
      projectId: project.id,
      roleId,
      role2Id,
      submittedId: submitted.id,
      shortlistedId: shortlisted.id,
      threadId: thread.id,
      issuedId: issued.id,
      acceptedId: accepted.id,
      acceptedThreadId: acceptedThread.id,
    };
  }

  function confirm(p: Person, body: Record<string, unknown>) {
    return request(server())
      .post("/v1/me/deletion")
      .set("Authorization", auth(p))
      .send(body);
  }

  function doorRequest(path: string, body: Record<string, unknown>) {
    return request(server())
      .post(path)
      .set(CLIENT_IP_HEADER, IP)
      .set(PROXY_SECRET_HEADER, PROXY_SECRET)
      .send(body);
  }

  async function adminToken(): Promise<string> {
    seq += 1;
    const admin = await prisma.user.create({
      data: {
        email: `${PREFIX}admin-${seq}@example.com`,
        role: "ADMIN",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    return (await tokens.issuePair({ userId: admin.id, role: "ADMIN" }))
      .accessToken;
  }

  /**
   * Move a deletion `days` into the past, with every stamp the hold put on
   * (what the clock would have done).
   */
  async function backdate(userId: string, days: number): Promise<Date> {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const was = user.deletedAt as Date;
    const to = new Date(was.getTime() - days * DAY_MS);
    await prisma.$transaction([
      prisma.user.update({ where: { id: userId }, data: { deletedAt: to } }),
      prisma.talentProfile.updateMany({
        where: { userId, deletedAt: was },
        data: { deletedAt: to },
      }),
      prisma.producerProfile.updateMany({
        where: { userId, deletedAt: was },
        data: { deletedAt: to },
      }),
      prisma.application.updateMany({
        where: { heldAt: was },
        data: { heldAt: to },
      }),
      prisma.booking.updateMany({
        where: { heldAt: was },
        data: { heldAt: to },
      }),
      prisma.thread.updateMany({
        where: { heldAt: was },
        data: { heldAt: to },
      }),
      prisma.project.updateMany({
        where: { heldAt: was },
        data: { heldAt: to },
      }),
      prisma.role.updateMany({ where: { heldAt: was }, data: { heldAt: to } }),
      prisma.bookingAttention.updateMany({
        where: { userId, createdAt: was },
        data: { createdAt: to },
      }),
    ]);
    return to;
  }

  async function cleanup(): Promise<void> {
    const users = await prisma.user.findMany({
      where: {
        OR: [
          { email: { startsWith: PREFIX } },
          // Erased accounts have lost their address.
          { erasedAt: { not: null } },
        ],
      },
      select: { id: true },
    });
    const ids = users.map((u) => u.id);
    await prisma.report.deleteMany({ where: { reporterId: { in: ids } } });
    await prisma.auditLog.deleteMany({ where: { actorId: { in: ids } } });
    await prisma.project.deleteMany({
      where: { producer: { userId: { in: ids } } },
    });
    await prisma.referralCode.deleteMany({
      where: { ownerUserId: { in: ids } },
    });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    await prisma.authRateLimit.deleteMany({
      where: {
        OR: [
          { key: { contains: PREFIX } },
          { key: { contains: IP } },
          { key: { startsWith: "account-delete" } },
        ],
      },
    });
    await prisma.emailOtp.deleteMany({
      where: { email: { startsWith: PREFIX } },
    });
  }

  beforeAll(async () => {
    appleKey = await makeSigningKey(`acct-del-apple-${process.pid}`);
    googleKey = await makeSigningKey(`acct-del-google-${process.pid}`);
    otherKey = await makeSigningKey(`acct-del-stranger-${process.pid}`);
    const cfg = AppConfigService.fromProcessEnv({
      ...process.env,
      PROXY_SHARED_SECRET: PROXY_SECRET,
      APPLE_CLIENT_IDS: TEST_APPLE_CLIENT_ID,
      GOOGLE_CLIENT_IDS: TEST_GOOGLE_CLIENT_ID,
    });
    ctx = await createTestApp((b) =>
      b
        .overrideProvider(AppConfigService)
        .useValue(cfg)
        .overrideProvider(JWKS_FETCHER)
        .useValue(
          new StubJwksFetcher({ apple: [appleKey], google: [googleKey] }),
        ),
    );
    prisma = ctx.app.get(PrismaService);
    tokens = ctx.app.get(TokenService);
    hasher = ctx.app.get(PasswordHasher);
    config = ctx.app.get(AppConfigService);
    erasure = ctx.app.get(AccountErasureService);
    release = ctx.app.get(AccountReleaseService);
    passwordHash = await hasher.hash(PASSWORD);
  });

  afterAll(async () => {
    await cleanup();
    await ctx.close();
  });

  beforeEach(async () => {
    jest.restoreAllMocks();
    switches({});
    ctx.email.clear();
    await cleanup();
  });

  // ===========================================================================
  // The confirmation
  // ===========================================================================

  describe("confirming it is the owner", () => {
    it("lists the ways each account can confirm", async () => {
      const cases: Array<[Parameters<typeof person>[1], string[]]> = [
        [{}, ["PASSWORD"]],
        [
          {
            identities: [
              { provider: "APPLE", subject: `${PREFIX}a-${seq}` },
              { provider: "GOOGLE", subject: `${PREFIX}g-${seq}` },
            ],
          },
          ["PASSWORD", "APPLE", "GOOGLE"],
        ],
        [
          {
            password: false,
            identities: [{ provider: "APPLE", subject: `${PREFIX}a2-${seq}` }],
          },
          ["APPLE"],
        ],
        [{ password: false }, ["EMAIL_CODE"]],
      ];
      for (const [opts, methods] of cases) {
        const p = await person("TALENT", opts);
        const res = await request(server())
          .get("/v1/me/deletion")
          .set("Authorization", auth(p))
          .expect(200);
        expect(res.body).toEqual({ methods });
      }
    });

    it("PASSWORD: a wrong one is refused; the right one (NFKC) deletes, signs out everywhere and is audited", async () => {
      const w = await seed();
      const wrong = await confirm(w.talent, {
        method: "PASSWORD",
        password: "not-it-at-all",
      }).expect(401);
      expect(wrong.body.code).toBe("REAUTH_FAILED");
      expect(
        (
          await prisma.user.findUniqueOrThrow({
            where: { id: w.talent.userId },
          })
        ).deletedAt,
      ).toBeNull();

      // A full-width "Ｐ" is the same password once NFKC-normalised.
      const ok = await confirm(w.talent, {
        method: "PASSWORD",
        password: `Ｐ${PASSWORD.slice(1)}`,
      }).expect(200);
      const deletedAt = new Date(ok.body.deletedAt);
      expect(new Date(ok.body.restorableUntil).getTime()).toBe(
        deletedAt.getTime() + 30 * DAY_MS,
      );
      expect(new Date(ok.body.releaseAt).getTime()).toBe(
        deletedAt.getTime() + 7 * DAY_MS,
      );
      const user = await prisma.user.findUniqueOrThrow({
        where: { id: w.talent.userId },
      });
      expect(user.deletedAt?.toISOString()).toBe(ok.body.deletedAt);

      await request(server())
        .get("/v1/me")
        .set("Authorization", auth(w.talent))
        .expect(401);
      expect(
        await prisma.refreshToken.count({
          where: { userId: w.talent.userId, revokedAt: null },
        }),
      ).toBe(0);
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: "user.self_delete", subjectId: w.talent.userId },
      });
      expect(audit.params).toMatchObject({ method: "PASSWORD" });
    });

    it("APPLE: someone else's valid token is refused; the account's own confirms", async () => {
      const subject = `${PREFIX}apple-own`;
      const p = await person("TALENT", {
        password: false,
        identities: [{ provider: "APPLE", subject }],
      });
      const stranger = await confirm(p, {
        method: "APPLE",
        identityToken: await appleToken(appleKey, {
          subject: `${PREFIX}apple-someone-else`,
          rawNonce: "n-1",
          email: "someone@example.com",
          emailVerified: true,
        }),
        rawNonce: "n-1",
      }).expect(401);
      expect(stranger.body.code).toBe("REAUTH_FAILED");

      const badNonce = await confirm(p, {
        method: "APPLE",
        identityToken: await appleToken(appleKey, { subject, rawNonce: "n-2" }),
        rawNonce: "n-other",
      }).expect(401);
      expect(badNonce.body.code).toBe("REAUTH_FAILED");

      await confirm(p, {
        method: "APPLE",
        identityToken: await appleToken(appleKey, { subject, rawNonce: "n-3" }),
        rawNonce: "n-3",
      }).expect(200);
    });

    it("GOOGLE: a forged or someone else's token is refused; the account's own confirms", async () => {
      const subject = `${PREFIX}google-own`;
      const p = await person("TALENT", {
        identities: [{ provider: "GOOGLE", subject }],
      });
      const forged = await confirm(p, {
        method: "GOOGLE",
        idToken: await googleToken(otherKey, { subject }),
      }).expect(401);
      expect(forged.body.code).toBe("REAUTH_FAILED");
      const stranger = await confirm(p, {
        method: "GOOGLE",
        idToken: await googleToken(googleKey, {
          subject: `${PREFIX}google-someone-else`,
        }),
      }).expect(401);
      expect(stranger.body.code).toBe("REAUTH_FAILED");

      await confirm(p, {
        method: "GOOGLE",
        idToken: await googleToken(googleKey, { subject }),
      }).expect(200);
    });

    it("EMAIL_CODE: only for a code-only account; a wrong code is refused, the emailed one confirms once", async () => {
      const withPassword = await person("TALENT");
      const notOffered = await request(server())
        .post("/v1/me/deletion/code")
        .set("Authorization", auth(withPassword))
        .expect(400);
      expect(notOffered.body.code).toBe("REAUTH_METHOD_UNAVAILABLE");
      const wrongMethod = await confirm(withPassword, {
        method: "EMAIL_CODE",
        code: "123456",
      }).expect(400);
      expect(wrongMethod.body.code).toBe("REAUTH_METHOD_UNAVAILABLE");
      expect(wrongMethod.body.params?.methods).toEqual(["PASSWORD"]);

      const p = await person("TALENT", { password: false });
      await request(server())
        .post("/v1/me/deletion/code")
        .set("Authorization", auth(p))
        .expect(204);
      const code = ctx.email.lastAccountCodeFor(p.email, "ACCOUNT_DELETION");
      const wrong = await confirm(p, {
        method: "EMAIL_CODE",
        code: code === "000000" ? "111111" : "000000",
      }).expect(401);
      expect(wrong.body.code).toBe("REAUTH_FAILED");
      await confirm(p, { method: "EMAIL_CODE", code }).expect(200);
      expect(
        await prisma.accountCode.count({
          where: { userId: p.userId, purpose: "ACCOUNT_DELETION" },
        }),
      ).toBe(0);
    });

    it("counts wrong proofs like sign-in failures: past the budget even the right one waits", async () => {
      const p = await person("TALENT");
      for (let i = 0; i < 10; i += 1) {
        await confirm(p, { method: "PASSWORD", password: `wrong-${i}` }).expect(
          401,
        );
      }
      const limited = await confirm(p, {
        method: "PASSWORD",
        password: PASSWORD,
      }).expect(429);
      expect(
        (await prisma.user.findUniqueOrThrow({ where: { id: p.userId } }))
          .deletedAt,
      ).toBeNull();
      expect(limited.body.params?.retryAfterSeconds).toBeGreaterThan(0);
    });

    it("a suspended account cannot delete itself", async () => {
      const p = await person("TALENT");
      await prisma.user.update({
        where: { id: p.userId },
        data: { suspendedAt: new Date(), suspensionReason: "spam" },
      });
      const res = await confirm(p, { method: "PASSWORD", password: PASSWORD });
      expect([401, 403]).toContain(res.status);
      expect(
        (await prisma.user.findUniqueOrThrow({ where: { id: p.userId } }))
          .deletedAt,
      ).toBeNull();
    });
  });

  // ===========================================================================
  // The older DELETE /v1/me
  // ===========================================================================

  describe("DELETE /v1/me (older apps)", () => {
    it("puts the account on the same hold", async () => {
      const w = await seed();
      await request(server())
        .delete("/v1/me")
        .set("Authorization", auth(w.talent))
        .expect(204);
      const user = await prisma.user.findUniqueOrThrow({
        where: { id: w.talent.userId },
      });
      expect(user.deletedAt).not.toBeNull();
      const app = await prisma.application.findUniqueOrThrow({
        where: { id: w.submittedId },
      });
      expect(app.status).toBe("SUBMITTED");
      expect(app.heldAt?.getTime()).toBe(user.deletedAt?.getTime());
    });

    it("answers 403 REAUTH_REQUIRED once ACCOUNT_DELETE_REQUIRE_REAUTH is on; the confirmed route still works", async () => {
      switches({ requireReauth: true });
      const p = await person("TALENT");
      const res = await request(server())
        .delete("/v1/me")
        .set("Authorization", auth(p))
        .expect(403);
      expect(res.body.code).toBe("REAUTH_REQUIRED");
      expect(
        (await prisma.user.findUniqueOrThrow({ where: { id: p.userId } }))
          .deletedAt,
      ).toBeNull();
      await confirm(p, { method: "PASSWORD", password: PASSWORD }).expect(200);
    });
  });

  // ===========================================================================
  // The hold
  // ===========================================================================

  describe("the week on hold", () => {
    it("a deleted talent's applications and offer are hidden from the producer and refuse every change; nobody is told", async () => {
      const w = await seed();
      await confirm(w.talent, {
        method: "PASSWORD",
        password: PASSWORD,
      }).expect(200);
      const p = auth(w.producer);

      const list = await request(server())
        .get(`/v1/projects/${w.projectId}/applications`)
        .set("Authorization", p)
        .expect(200);
      const listed = (list.body.items as Array<{ id: string }>).map(
        (a) => a.id,
      );
      expect(listed).not.toContain(w.submittedId);
      expect(listed).not.toContain(w.shortlistedId);

      const stats = await request(server())
        .get(`/v1/projects/${w.projectId}/stats`)
        .set("Authorization", p)
        .expect(200);
      expect(stats.body.submitted).toBe(0);
      expect(stats.body.shortlisted).toBe(0);
      expect(stats.body.newCount).toBe(0);
      expect(stats.body.booked).toBe(1);

      await request(server())
        .get(`/v1/applications/${w.submittedId}`)
        .set("Authorization", p)
        .expect(404);
      for (const action of ["shortlist", "reject"]) {
        const res = await request(server())
          .post(`/v1/applications/${w.submittedId}/${action}`)
          .set("Authorization", p)
          .send({});
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("ON_HOLD");
      }
      const bulk = await request(server())
        .post("/v1/applications/reject")
        .set("Authorization", p)
        .send({ applicationIds: [w.submittedId] })
        .expect(200);
      expect(bulk.body.results[0].outcome).toBe("SKIPPED");

      const bookings = await request(server())
        .get("/v1/bookings")
        .set("Authorization", p)
        .expect(200);
      expect(
        (bookings.body.items as Array<{ id: string }>).map((b) => b.id),
      ).not.toContain(w.issuedId);
      await request(server())
        .get(`/v1/bookings/${w.issuedId}`)
        .set("Authorization", p)
        .expect(404);
      const cancel = await request(server())
        .post(`/v1/bookings/${w.issuedId}/cancel`)
        .set("Authorization", p)
        .send({})
        .expect(409);
      expect(cancel.body.code).toBe("ON_HOLD");

      const thread = await prisma.thread.findUniqueOrThrow({
        where: { id: w.threadId },
      });
      expect(thread.closedAt).not.toBeNull();
      expect(thread.heldFromStatus).toBe("PENDING");
      const offer = await prisma.booking.findUniqueOrThrow({
        where: { id: w.issuedId },
      });
      expect(offer.status).toBe("ISSUED");

      await settle();
      expect(
        await prisma.notification.count({
          where: { userId: w.producer.userId },
        }),
      ).toBe(0);
    });

    it("held rows leave the tab counts (GET /v1/me/badges) and come back with the restore", async () => {
      const w = await seed();
      const badges = async (p: Person) =>
        (
          await request(server())
            .get("/v1/me/badges")
            .set("Authorization", auth(p))
            .expect(200)
        ).body as { today: number | null; projects: number | null };

      // Before: the producer counts the talent's SUBMITTED application, the
      // talent counts the ISSUED offer.
      const producerBefore = (await badges(w.producer)).projects as number;
      const talentBefore = (await badges(w.talent)).today as number;
      expect(producerBefore).toBeGreaterThanOrEqual(1);
      expect(talentBefore).toBeGreaterThanOrEqual(1);

      // The talent's week: their application is held, off the producer's count.
      await confirm(w.talent, {
        method: "PASSWORD",
        password: PASSWORD,
      }).expect(200);
      expect((await badges(w.producer)).projects).toBe(producerBefore - 1);
      await doorRequest("/v1/auth/password/login", {
        email: w.talent.email,
        password: PASSWORD,
      }).expect(200);
      expect((await badges(w.producer)).projects).toBe(producerBefore);

      // The producer's week: the offer is held, off the talent's Today.
      await confirm(w.producer, {
        method: "PASSWORD",
        password: PASSWORD,
      }).expect(200);
      expect((await badges(w.talent)).today).toBe(talentBefore - 1);
      await doorRequest("/v1/auth/password/login", {
        email: w.producer.email,
        password: PASSWORD,
      }).expect(200);
      expect((await badges(w.talent)).today).toBe(talentBefore);
    });

    it("a deleted producer's live call reads as closed, the offer is hidden and refused, the confirmed day is flagged; nobody is told and no push goes to the account", async () => {
      const w = await seed();
      await prisma.deviceToken.create({
        data: {
          userId: w.producer.userId,
          token: `${PREFIX}ExponentPushToken[p]`,
          platform: "IOS",
        },
      });
      await confirm(w.producer, {
        method: "PASSWORD",
        password: PASSWORD,
      }).expect(200);
      const t = auth(w.talent);

      const project = await prisma.project.findUniqueOrThrow({
        where: { id: w.projectId },
        include: { roles: true },
      });
      expect(project.status).toBe("CLOSED");
      expect(project.heldFromStatus).toBe("PUBLISHED");
      expect(project.roles.every((r) => r.closedAt !== null)).toBe(true);

      const mine = await request(server())
        .get("/v1/bookings/me")
        .set("Authorization", t)
        .expect(200);
      expect(
        (mine.body.items as Array<{ id: string }>).map((b) => b.id),
      ).not.toContain(w.issuedId);
      await request(server())
        .get(`/v1/bookings/me/${w.issuedId}`)
        .set("Authorization", t)
        .expect(404);
      const accept = await request(server())
        .post(`/v1/bookings/${w.issuedId}/accept`)
        .set("Authorization", t)
        .send({})
        .expect(409);
      expect(accept.body.code).toBe("ON_HOLD");

      const flagged = await prisma.bookingAttention.findUniqueOrThrow({
        where: { bookingId: w.acceptedId },
      });
      expect(flagged.reason).toBe("ACCOUNT_DELETED");
      expect(
        (
          await prisma.booking.findUniqueOrThrow({
            where: { id: w.acceptedId },
          })
        ).status,
      ).toBe("ACCEPTED");

      const devices = ctx.app.get(DeviceTokenRepository);
      expect(await devices.listLiveForUsers([w.producer.userId])).toEqual([]);

      await settle();
      expect(
        await prisma.notification.count({
          where: { userId: { in: [w.talent.userId, w.other.userId] } },
        }),
      ).toBe(0);
    });
  });

  // ===========================================================================
  // Restore
  // ===========================================================================

  describe("coming back within the week", () => {
    async function expectEverythingBack(w: World, lockedAt: Date) {
      const apps = byIds(
        await prisma.application.findMany({
          where: { id: { in: [w.submittedId, w.shortlistedId] } },
        }),
        [w.submittedId, w.shortlistedId],
      );
      expect(apps.map((a) => [a.status, a.heldAt])).toEqual([
        ["SUBMITTED", null],
        ["SHORTLISTED", null],
      ]);
      const offer = await prisma.booking.findUniqueOrThrow({
        where: { id: w.issuedId },
      });
      expect([offer.status, offer.heldAt]).toEqual(["ISSUED", null]);
      const thread = await prisma.thread.findUniqueOrThrow({
        where: { id: w.threadId },
      });
      expect([
        thread.closedAt,
        thread.conversationStatus,
        thread.heldAt,
      ]).toEqual([null, "PENDING", null]);
      const project = await prisma.project.findUniqueOrThrow({
        where: { id: w.projectId },
        include: { roles: true },
      });
      expect([project.status, project.closedAt, project.heldAt]).toEqual([
        "PUBLISHED",
        null,
        null,
      ]);
      expect(project.roles.every((r) => r.closedAt === null)).toBe(true);
      expect(
        await prisma.bookingAttention.count({
          where: { createdAt: lockedAt, resolvedAt: null },
        }),
      ).toBe(0);
    }

    async function deleteBoth(w: World): Promise<Date> {
      await confirm(w.producer, {
        method: "PASSWORD",
        password: PASSWORD,
      }).expect(200);
      const res = await confirm(w.talent, {
        method: "PASSWORD",
        password: PASSWORD,
      }).expect(200);
      return new Date(res.body.deletedAt);
    }

    it("the password door restores everything, the talent's own visibility included", async () => {
      const w = await seed();
      await prisma.talentProfile.update({
        where: { id: w.talent.profileId },
        data: { visibility: "APPLICATIONS_ONLY" },
      });
      await confirm(w.producer, {
        method: "PASSWORD",
        password: PASSWORD,
      }).expect(200);
      const producerLock = (
        await prisma.user.findUniqueOrThrow({
          where: { id: w.producer.userId },
        })
      ).deletedAt as Date;

      const back = await doorRequest("/v1/auth/password/login", {
        email: w.producer.email,
        password: PASSWORD,
      }).expect(200);
      expect((back.body as TokenPair).accountRestored).toBe(true);
      await expectEverythingBack(w, producerLock);

      // A normal sign-in afterwards says nothing of it.
      const again = await doorRequest("/v1/auth/password/login", {
        email: w.producer.email,
        password: PASSWORD,
      }).expect(200);
      expect(again.body.accountRestored).toBeUndefined();

      // The talent: hidden for the week, back as it chose.
      await confirm(w.talent, {
        method: "PASSWORD",
        password: PASSWORD,
      }).expect(200);
      expect(
        (
          await prisma.talentProfile.findUniqueOrThrow({
            where: { id: w.talent.profileId },
          })
        ).visibility,
      ).toBe("HIDDEN");
      await doorRequest("/v1/auth/password/login", {
        email: w.talent.email,
        password: PASSWORD,
      }).expect(200);
      const profile = await prisma.talentProfile.findUniqueOrThrow({
        where: { id: w.talent.profileId },
      });
      expect([profile.deletedAt, profile.visibility]).toEqual([
        null,
        "APPLICATIONS_ONLY",
      ]);
    });

    it("an offer stays held while the other side is still deleted, and comes back with the second restore", async () => {
      const w = await seed();
      await deleteBoth(w);
      await doorRequest("/v1/auth/password/login", {
        email: w.talent.email,
        password: PASSWORD,
      }).expect(200);
      const stillHeld = await prisma.booking.findUniqueOrThrow({
        where: { id: w.issuedId },
      });
      expect(stillHeld.heldAt).not.toBeNull();
      await doorRequest("/v1/auth/password/login", {
        email: w.producer.email,
        password: PASSWORD,
      }).expect(200);
      expect(
        (await prisma.booking.findUniqueOrThrow({ where: { id: w.issuedId } }))
          .heldAt,
      ).toBeNull();
    });

    it("the Apple door restores", async () => {
      const subject = `${PREFIX}apple-door`;
      const w = await seed({
        password: false,
        identities: [{ provider: "APPLE", subject }],
      });
      await request(server())
        .delete("/v1/me")
        .set("Authorization", auth(w.talent))
        .expect(204);
      const back = await doorRequest("/v1/auth/apple", {
        identityToken: await appleToken(appleKey, {
          subject,
          rawNonce: "door",
          email: w.talent.email,
          emailVerified: true,
        }),
        rawNonce: "door",
        intent: "signin",
      }).expect(200);
      expect(back.body.accountRestored).toBe(true);
      expect(
        (
          await prisma.application.findUniqueOrThrow({
            where: { id: w.submittedId },
          })
        ).heldAt,
      ).toBeNull();
    });

    it("the Google door restores", async () => {
      const subject = `${PREFIX}google-door`;
      const w = await seed({
        password: false,
        identities: [{ provider: "GOOGLE", subject }],
      });
      await request(server())
        .delete("/v1/me")
        .set("Authorization", auth(w.talent))
        .expect(204);
      const back = await doorRequest("/v1/auth/google", {
        idToken: await googleToken(googleKey, {
          subject,
          email: w.talent.email,
          emailVerified: true,
        }),
        intent: "signin",
      }).expect(200);
      expect(back.body.accountRestored).toBe(true);
    });

    it("the email-code door restores, and email/status sends the app to sign-in meanwhile", async () => {
      const w = await seed({ password: false });
      await request(server())
        .delete("/v1/me")
        .set("Authorization", auth(w.talent))
        .expect(204);
      const status = await doorRequest("/v1/auth/email/status", {
        email: w.talent.email,
      }).expect(200);
      expect(status.body).toEqual({ exists: true });

      await doorRequest("/v1/auth/otp/request", {
        email: w.talent.email,
      }).expect(204);
      const back = await doorRequest("/v1/auth/otp/verify", {
        email: w.talent.email,
        code: ctx.email.lastCodeFor(w.talent.email),
      }).expect(200);
      expect(back.body.accountRestored).toBe(true);
      expect(back.body.user.id).toBe(w.talent.userId);
    });

    it("an admin restore brings back the same", async () => {
      const w = await seed();
      await confirm(w.producer, {
        method: "PASSWORD",
        password: PASSWORD,
      }).expect(200);
      const lockedAt = (
        await prisma.user.findUniqueOrThrow({
          where: { id: w.producer.userId },
        })
      ).deletedAt as Date;
      const admin = await adminToken();
      const res = await request(server())
        .post(`/v1/admin/users/${w.producer.userId}/restore`)
        .set("Authorization", `Bearer ${admin}`)
        .expect(200);
      expect(res.body.deletedAt).toBeNull();
      await expectEverythingBack(w, lockedAt);
    });

    it("after 30 days every door answers ACCOUNT_LOCKED; an admin can still restore", async () => {
      const w = await seed();
      await confirm(w.producer, {
        method: "PASSWORD",
        password: PASSWORD,
      }).expect(200);
      const lockedAt = await backdate(w.producer.userId, 31);

      const password = await doorRequest("/v1/auth/password/login", {
        email: w.producer.email,
        password: PASSWORD,
      }).expect(403);
      expect(password.body.code).toBe("ACCOUNT_LOCKED");
      await doorRequest("/v1/auth/otp/request", {
        email: w.producer.email,
      }).expect(204);
      const code = await doorRequest("/v1/auth/otp/verify", {
        email: w.producer.email,
        code: ctx.email.lastCodeFor(w.producer.email),
      }).expect(403);
      expect(code.body.code).toBe("ACCOUNT_LOCKED");
      const status = await doorRequest("/v1/auth/email/status", {
        email: w.producer.email,
      }).expect(200);
      expect(status.body).toEqual({ exists: false });

      const admin = await adminToken();
      await request(server())
        .post(`/v1/admin/users/${w.producer.userId}/restore`)
        .set("Authorization", `Bearer ${admin}`)
        .expect(200);
      await expectEverythingBack(w, lockedAt);
    });

    it("an account deleted before the hold existed (nothing held) comes back by sign-in within 30 days", async () => {
      const w = await seed();
      // As the old DELETE left it: locked, nothing stamped.
      const lockedAt = new Date(Date.now() - 2 * DAY_MS);
      await prisma.user.update({
        where: { id: w.talent.userId },
        data: { deletedAt: lockedAt },
      });
      await prisma.talentProfile.update({
        where: { id: w.talent.profileId },
        data: { deletedAt: lockedAt, visibility: "HIDDEN" },
      });
      const back = await doorRequest("/v1/auth/password/login", {
        email: w.talent.email,
        password: PASSWORD,
      }).expect(200);
      expect(back.body.accountRestored).toBe(true);
      expect(
        (
          await prisma.talentProfile.findUniqueOrThrow({
            where: { id: w.talent.profileId },
          })
        ).visibility,
      ).toBe("PUBLIC");
    });
  });

  // ===========================================================================
  // Day 7: the release, and coming back after it
  // ===========================================================================

  describe("day 7: the release", () => {
    const withdrawnNoticesFor = (userId: string) =>
      prisma.notification.count({
        where: { userId, type: "APPLICATION_WITHDRAWN" },
      });
    const cancelledNoticesFor = (userId: string) =>
      prisma.notification.count({
        where: { userId, type: "BOOKING_CANCELLED" },
      });

    it("ends a talent's held offer and applications with the erase switch off, tells the producer, touches only stamped rows, and is safe to run twice", async () => {
      switches({ erasureEnabled: false });
      const w = await seed();
      await confirm(w.talent, {
        method: "PASSWORD",
        password: PASSWORD,
      }).expect(200);
      // An open application this deletion did not stamp (e.g. held by an
      // earlier deletion): the release must leave it alone.
      const role3 = await role(w.projectId, "Neighbour");
      const unstamped = await prisma.application.create({
        data: {
          roleId: role3,
          talentId: w.talent.profileId,
          selectedMediaIds: [],
          heldAt: new Date("2026-01-01T00:00:00Z"),
        },
      });
      // Not due before day 7.
      await backdate(w.talent.userId, 6);
      expect(await release.releaseDueHolds()).toBe(0);
      const lockedAt = await backdate(w.talent.userId, 2);

      expect(await release.releaseDueHolds()).toBe(1);

      const apps = byIds(
        await prisma.application.findMany({
          where: { id: { in: [w.submittedId, w.shortlistedId, unstamped.id] } },
        }),
        [w.submittedId, w.shortlistedId, unstamped.id],
      );
      expect(apps.map((a) => [a.id, a.status, a.heldAt])).toEqual([
        [w.submittedId, "WITHDRAWN", null],
        [w.shortlistedId, "WITHDRAWN", null],
        [unstamped.id, "SUBMITTED", new Date("2026-01-01T00:00:00Z")],
      ]);
      const offer = await prisma.booking.findUniqueOrThrow({
        where: { id: w.issuedId },
      });
      expect([offer.status, offer.heldAt, offer.cancelReasonCode]).toEqual([
        "CANCELLED",
        null,
        "SYSTEM",
      ]);
      const user = await prisma.user.findUniqueOrThrow({
        where: { id: w.talent.userId },
      });
      expect(user.holdReleasedAt).not.toBeNull();
      expect(user.deletedAt?.getTime()).toBe(lockedAt.getTime());
      // The conversation stays on hold; nothing else is touched.
      const thread = await prisma.thread.findUniqueOrThrow({
        where: { id: w.threadId },
      });
      expect(thread.heldAt?.getTime()).toBe(lockedAt.getTime());
      expect(thread.closedAt).not.toBeNull();

      // The producer hears of each withdrawal; the talent, who left, of no
      // cancelled offer.
      expect(
        await eventually(
          () => withdrawnNoticesFor(w.producer.userId),
          (n) => n === 2,
        ),
      ).toBe(2);
      expect(await cancelledNoticesFor(w.talent.userId)).toBe(0);
      // The producer can open the withdrawn application again (no longer
      // held), flagged as a deleted account.
      const opened = await request(server())
        .get(`/v1/applications/${w.submittedId}`)
        .set("Authorization", auth(w.producer))
        .expect(200);
      expect(opened.body.status).toBe("WITHDRAWN");
      expect(opened.body.talent.accountDeleted).toBe(true);

      // A second run has nothing to do and tells nobody again.
      expect(await release.releaseDueHolds()).toBe(0);
      await settle();
      expect(await withdrawnNoticesFor(w.producer.userId)).toBe(2);
    });

    it("ends a producer's held offer and tells the talent; projects, roles, conversations, the flag and team places stay on hold", async () => {
      const w = await seed();
      const teammate = await person("PRODUCER");
      await prisma.projectMember.create({
        data: {
          projectId: w.projectId,
          userId: teammate.userId,
          permission: "EDITOR",
        },
      });
      await confirm(w.producer, {
        method: "PASSWORD",
        password: PASSWORD,
      }).expect(200);
      const lockedAt = await backdate(w.producer.userId, 8);

      expect(await release.releaseDueHolds()).toBe(1);

      const offer = await prisma.booking.findUniqueOrThrow({
        where: { id: w.issuedId },
      });
      expect([offer.status, offer.heldAt]).toEqual(["CANCELLED", null]);
      expect(
        await eventually(
          () => cancelledNoticesFor(w.talent.userId),
          (n) => n === 1,
        ),
      ).toBe(1);
      // The talent's own applications are theirs: untouched.
      const apps = byIds(
        await prisma.application.findMany({
          where: { id: { in: [w.submittedId, w.shortlistedId] } },
        }),
        [w.submittedId, w.shortlistedId],
      );
      expect(apps.map((a) => a.status)).toEqual(["SUBMITTED", "SHORTLISTED"]);
      const project = await prisma.project.findUniqueOrThrow({
        where: { id: w.projectId },
        include: { roles: true },
      });
      expect([project.status, project.heldAt?.getTime()]).toEqual([
        "CLOSED",
        lockedAt.getTime(),
      ]);
      expect(
        project.roles.every((r) => r.heldAt?.getTime() === lockedAt.getTime()),
      ).toBe(true);
      const threads = await prisma.thread.findMany({
        where: { id: { in: [w.threadId, w.acceptedThreadId] } },
      });
      expect(
        threads.every((t) => t.heldAt?.getTime() === lockedAt.getTime()),
      ).toBe(true);
      expect(
        await prisma.bookingAttention.count({
          where: { bookingId: w.acceptedId, resolvedAt: null },
        }),
      ).toBe(1);
      expect(
        await prisma.projectMember.count({ where: { projectId: w.projectId } }),
      ).toBe(1);
    });

    it("a restore before day 7 is full", async () => {
      const w = await seed();
      await confirm(w.talent, {
        method: "PASSWORD",
        password: PASSWORD,
      }).expect(200);
      await backdate(w.talent.userId, 6);
      expect(await release.releaseDueHolds()).toBe(0);

      const back = await doorRequest("/v1/auth/password/login", {
        email: w.talent.email,
        password: PASSWORD,
      }).expect(200);
      expect(back.body.accountRestored).toBe(true);
      expect(back.body.accountRestoredPartly).toBeUndefined();
      const apps = byIds(
        await prisma.application.findMany({
          where: { id: { in: [w.submittedId, w.shortlistedId] } },
        }),
        [w.submittedId, w.shortlistedId],
      );
      expect(apps.map((a) => [a.status, a.heldAt])).toEqual([
        ["SUBMITTED", null],
        ["SHORTLISTED", null],
      ]);
      const offer = await prisma.booking.findUniqueOrThrow({
        where: { id: w.issuedId },
      });
      expect([offer.status, offer.heldAt]).toEqual(["ISSUED", null]);
      const thread = await prisma.thread.findUniqueOrThrow({
        where: { id: w.threadId },
      });
      expect([thread.closedAt, thread.conversationStatus]).toEqual([
        null,
        "PENDING",
      ]);
    });

    it("a talent's restore after day 7 is partial: the withdrawals stay, their conversation stays closed, the profile comes back", async () => {
      const w = await seed();
      await prisma.talentProfile.update({
        where: { id: w.talent.profileId },
        data: { visibility: "APPLICATIONS_ONLY" },
      });
      await prisma.mediaAsset.create({
        data: {
          talentId: w.talent.profileId,
          kind: "IMAGE",
          url: "https://example.test/media/talents/x/kept.jpg",
        },
      });
      await confirm(w.talent, {
        method: "PASSWORD",
        password: PASSWORD,
      }).expect(200);
      await backdate(w.talent.userId, 8);
      expect(await release.releaseDueHolds()).toBe(1);
      await settle();

      const back = await doorRequest("/v1/auth/password/login", {
        email: w.talent.email,
        password: PASSWORD,
      }).expect(200);
      expect(back.body.accountRestored).toBe(true);
      expect(back.body.accountRestoredPartly).toBe(true);

      const user = await prisma.user.findUniqueOrThrow({
        where: { id: w.talent.userId },
      });
      expect([user.deletedAt, user.holdReleasedAt]).toEqual([null, null]);
      const profile = await prisma.talentProfile.findUniqueOrThrow({
        where: { id: w.talent.profileId },
      });
      expect([profile.deletedAt, profile.visibility]).toEqual([
        null,
        "APPLICATIONS_ONLY",
      ]);
      expect(
        await prisma.mediaAsset.count({
          where: { talentId: w.talent.profileId },
        }),
      ).toBe(1);
      // Withdrawn and cancelled stay so.
      const apps = await prisma.application.findMany({
        where: { id: { in: [w.submittedId, w.shortlistedId] } },
      });
      expect(apps.every((a) => a.status === "WITHDRAWN")).toBe(true);
      const offer = await prisma.booking.findUniqueOrThrow({
        where: { id: w.issuedId },
      });
      expect(offer.status).toBe("CANCELLED");
      // Its conversation reads as a withdrawal leaves it: closed, archived,
      // no longer held.
      const thread = await prisma.thread.findUniqueOrThrow({
        where: { id: w.threadId },
      });
      expect(thread.closedAt).not.toBeNull();
      expect([thread.conversationStatus, thread.heldAt]).toEqual([
        "ARCHIVED",
        null,
      ]);
      // The producer's notice is not taken back.
      expect(await withdrawnNoticesFor(w.producer.userId)).toBe(2);
    });

    it("a producer's restore after day 7 is partial: the cancelled offer stays, projects and roles reopen, conversations reopen, the flag goes, team places stay", async () => {
      const w = await seed();
      const teammate = await person("PRODUCER");
      await prisma.projectMember.create({
        data: {
          projectId: w.projectId,
          userId: teammate.userId,
          permission: "REVIEWER",
        },
      });
      await confirm(w.producer, {
        method: "PASSWORD",
        password: PASSWORD,
      }).expect(200);
      const lockedAt = await backdate(w.producer.userId, 8);
      expect(await release.releaseDueHolds()).toBe(1);
      await settle();

      await doorRequest("/v1/auth/otp/request", {
        email: w.producer.email,
      }).expect(204);
      const back = await doorRequest("/v1/auth/otp/verify", {
        email: w.producer.email,
        code: ctx.email.lastCodeFor(w.producer.email),
      }).expect(200);
      expect(back.body.accountRestored).toBe(true);
      expect(back.body.accountRestoredPartly).toBe(true);

      const offer = await prisma.booking.findUniqueOrThrow({
        where: { id: w.issuedId },
      });
      expect([offer.status, offer.heldAt]).toEqual(["CANCELLED", null]);
      const project = await prisma.project.findUniqueOrThrow({
        where: { id: w.projectId },
        include: { roles: true },
      });
      expect([project.status, project.closedAt, project.heldAt]).toEqual([
        "PUBLISHED",
        null,
        null,
      ]);
      expect(
        project.roles.every((r) => r.closedAt === null && r.heldAt === null),
      ).toBe(true);
      // The offer's conversation: as a cancel before acceptance leaves it,
      // open and PENDING. The confirmed day's: back as it was.
      const offerThread = await prisma.thread.findUniqueOrThrow({
        where: { id: w.threadId },
      });
      expect([
        offerThread.closedAt,
        offerThread.conversationStatus,
        offerThread.heldAt,
      ]).toEqual([null, "PENDING", null]);
      const acceptedThread = await prisma.thread.findUniqueOrThrow({
        where: { id: w.acceptedThreadId },
      });
      expect([
        acceptedThread.closedAt,
        acceptedThread.conversationStatus,
        acceptedThread.heldAt,
      ]).toEqual([null, "CONFIRMED", null]);
      expect(
        await prisma.bookingAttention.count({
          where: { createdAt: lockedAt, resolvedAt: null },
        }),
      ).toBe(0);
      expect(
        await prisma.projectMember.count({ where: { projectId: w.projectId } }),
      ).toBe(1);
      const user = await prisma.user.findUniqueOrThrow({
        where: { id: w.producer.userId },
      });
      expect(user.holdReleasedAt).toBeNull();
      // The talent's cancellation notice stands.
      expect(await cancelledNoticesFor(w.talent.userId)).toBe(1);
    });

    it("an account deleted 10 days before this ships is released on the first run and can still come back until day 30", async () => {
      switches({ erasureEnabled: true });
      const w = await seed();
      const res = await confirm(w.talent, {
        method: "PASSWORD",
        password: PASSWORD,
      }).expect(200);
      expect(res.body.restorableUntil).toBeDefined();
      // Past the old week: it would have been due for the erase.
      const lockedAt = await backdate(w.talent.userId, 10);
      expect(await erasure.eraseDueAccounts()).toBe(0);
      expect(await release.releaseDueHolds()).toBe(1);
      await settle();
      // Due for the erase only from day 30.
      expect(
        await erasure.eraseDueAccounts(
          new Date(lockedAt.getTime() + 30 * DAY_MS - 60_000),
        ),
      ).toBe(0);
      const back = await doorRequest("/v1/auth/password/login", {
        email: w.talent.email,
        password: PASSWORD,
      }).expect(200);
      expect([
        back.body.accountRestored,
        back.body.accountRestoredPartly,
      ]).toEqual([true, true]);
    });
  });

  // ===========================================================================
  // The erase job
  // ===========================================================================

  describe("the erase job", () => {
    const later = () => new Date(Date.now() + 31 * DAY_MS);

    it("does nothing while ACCOUNT_ERASURE_ENABLED is off", async () => {
      const w = await seed();
      await confirm(w.talent, {
        method: "PASSWORD",
        password: PASSWORD,
      }).expect(200);
      expect(await erasure.eraseDueAccounts(later())).toBe(0);
      const user = await prisma.user.findUniqueOrThrow({
        where: { id: w.talent.userId },
      });
      expect([user.erasedAt, user.email]).toEqual([null, w.talent.email]);
      expect(
        await prisma.application.count({
          where: { talentId: w.talent.profileId },
        }),
      ).toBe(2);
    });

    it("leaves an account inside its 30 days alone, even past the day-7 release", async () => {
      switches({ erasureEnabled: true });
      const w = await seed();
      await confirm(w.talent, {
        method: "PASSWORD",
        password: PASSWORD,
      }).expect(200);
      expect(await erasure.eraseDueAccounts(new Date())).toBe(0);
      await backdate(w.talent.userId, 29);
      expect(await erasure.eraseDueAccounts(new Date())).toBe(0);
    });

    it("erases a talent at day 30 after the day-7 release: no second notice, the personal rows and numbers go, the legal and dispute ones stay, and the withdrawals the producer was told about stay anonymised", async () => {
      switches({ erasureEnabled: true });
      const w = await seed();
      const T = w.talent;
      const P = w.producer;

      // A confirmed day (kept with its conversation and rating) ...
      const role3 = await role(w.projectId, "Neighbour");
      const bookedApp = await prisma.application.create({
        data: {
          roleId: role3,
          talentId: T.profileId,
          selectedMediaIds: [],
          status: "BOOKED",
        },
      });
      const bookedThread = await prisma.thread.create({
        data: {
          applicationId: bookedApp.id,
          talentId: T.profileId,
          producerId: P.profileId,
          conversationStatus: "CONFIRMED",
        },
      });
      const keptMessage = await prisma.message.create({
        data: {
          threadId: bookedThread.id,
          fromId: T.userId,
          toId: P.userId,
          body: "See you at nine",
        },
      });
      const keptBooking = await prisma.booking.create({
        data: {
          applicationId: bookedApp.id,
          roleId: role3,
          talentId: T.profileId,
          producerId: P.profileId,
          status: "COMPLETED",
          agreedPayStatus: "PAID",
          acceptedAt: new Date(),
          completedAt: new Date(),
        },
      });
      await prisma.rating.create({
        data: {
          bookingId: keptBooking.id,
          direction: "TALENT_RATES_PRODUCER",
          talentId: T.profileId,
          producerId: P.profileId,
          score: 5,
          comment: "Great set",
        },
      });
      // ... a conversation under an open report (kept) ...
      const role4 = await role(w.projectId, "Passer-by");
      const reportedApp = await prisma.application.create({
        data: {
          roleId: role4,
          talentId: T.profileId,
          selectedMediaIds: [],
          status: "SHORTLISTED",
        },
      });
      const reportedThread = await prisma.thread.create({
        data: {
          applicationId: reportedApp.id,
          talentId: T.profileId,
          producerId: P.profileId,
        },
      });
      const reportedMessage = await prisma.message.create({
        data: {
          threadId: reportedThread.id,
          fromId: T.userId,
          toId: P.userId,
          body: "Reported words",
        },
      });
      await prisma.report.create({
        data: {
          reporterId: P.userId,
          subjectType: "MESSAGE",
          subjectId: reportedMessage.id,
          reason: "HARASSMENT",
        },
      });
      // ... a message in the shortlisted (not kept) conversation ...
      await prisma.message.create({
        data: {
          threadId: w.threadId,
          fromId: T.userId,
          toId: P.userId,
          body: "Hello from the talent",
        },
      });
      // ... and the account's own rows.
      await prisma.mediaAsset.create({
        data: {
          talentId: T.profileId,
          kind: "IMAGE",
          url: "https://example.test/media/talents/x/photo.jpg",
        },
      });
      await prisma.deviceToken.create({
        data: { userId: T.userId, token: `${PREFIX}tok-t`, platform: "IOS" },
      });
      await prisma.userConsent.create({
        data: {
          userId: T.userId,
          doc: "TERMS",
          version: "2026-01",
          locale: "en",
        },
      });
      await prisma.report.create({
        data: {
          reporterId: T.userId,
          subjectType: "PRODUCER_PROFILE",
          subjectId: P.profileId,
          reason: "SPAM",
        },
      });
      await prisma.talentProducerBlock.create({
        data: { talentId: T.profileId, producerId: P.profileId },
      });
      await prisma.verification.create({
        data: {
          userId: T.userId,
          kind: "NATIONAL_ID",
          status: "APPROVED",
          documentKey: "verifications/t/front.jpg",
          referenceNumber: "REF-1",
          taxIdNumber: "123456789",
          note: "my note",
        },
      });
      await prisma.planChange.create({
        data: { userId: T.userId, fromPlan: "FREE", toPlan: "PRO" },
      });
      await prisma.referralCode.create({
        data: {
          code: `${PREFIX}CODE`.toUpperCase().replace(/[^A-Z0-9]/g, ""),
          kind: "PERSONAL",
          maxUses: 5,
          ownerUserId: T.userId,
          ownerDeviceIds: ["device-1"],
        },
      });
      await prisma.externalCredit.create({
        data: { talentId: T.profileId, title: "Old film" },
      });
      await prisma.supportRequest.create({
        data: { userId: T.userId, subject: "Help", message: "Please" },
      });

      // What the talent wrote on an application: cleared at the erase.
      await prisma.application.update({
        where: { id: w.submittedId },
        data: {
          note: "Pick me",
          selectedMediaIds: ["m-1"],
          requiredSkillHits: 2,
        },
      });

      await confirm(T, { method: "PASSWORD", password: PASSWORD }).expect(200);
      await settle();

      // Day 7: the release withdraws the three held applications (and
      // cancels the offer) and tells the producer of each.
      expect(
        await release.releaseDueHolds(new Date(Date.now() + 8 * DAY_MS)),
      ).toBe(1);
      const withdrawnNotices = () =>
        prisma.notification.count({
          where: { userId: P.userId, type: "APPLICATION_WITHDRAWN" },
        });
      expect(await eventually(withdrawnNotices, (n) => n === 3)).toBe(3);

      // Day 30: the erase finds nothing left to wind down and tells nobody
      // again.
      expect(await erasure.eraseDueAccounts(later())).toBe(1);
      await settle();
      expect(await withdrawnNotices()).toBe(3);

      // Kept, anonymised: the withdrawals the producer was told about, so
      // the notice still opens. Their conversation and offer go, as before.
      // Both rows can share a createdAt, so order them by the expected ids.
      const order = [w.submittedId, w.shortlistedId];
      const keptApps = (
        await prisma.application.findMany({
          where: { id: { in: order } },
        })
      ).sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
      expect(
        keptApps.map((a) => [
          a.id,
          a.roleId,
          a.talentId,
          a.status,
          a.note,
          a.selectedMediaIds,
          a.requiredSkillHits,
          a.heldAt,
        ]),
      ).toEqual([
        [w.submittedId, w.roleId, T.profileId, "WITHDRAWN", null, [], 0, null],
        [
          w.shortlistedId,
          w.role2Id,
          T.profileId,
          "WITHDRAWN",
          null,
          [],
          0,
          null,
        ],
      ]);
      expect(await prisma.thread.count({ where: { id: w.threadId } })).toBe(0);
      expect(await prisma.booking.count({ where: { id: w.issuedId } })).toBe(0);

      // The old notice's application still reads, as a deleted account.
      const opened = await request(server())
        .get(`/v1/applications/${w.submittedId}`)
        .set("Authorization", auth(P))
        .expect(200);
      expect(opened.body).toMatchObject({
        id: w.submittedId,
        status: "WITHDRAWN",
        note: null,
        selectedMediaIds: [],
        threadId: null,
        skillMatch: null,
        talent: {
          id: T.profileId,
          displayName: "",
          primaryPhotoUrl: null,
          ageYears: null,
          gender: null,
          categories: [],
          verifiedAt: null,
          accountDeleted: true,
        },
      });
      // Kept: the agreed booking, its conversation word for word, its rating.
      expect(
        (
          await prisma.message.findUniqueOrThrow({
            where: { id: keptMessage.id },
          })
        ).body,
      ).toBe("See you at nine");
      expect(
        await prisma.rating.count({ where: { bookingId: keptBooking.id } }),
      ).toBe(1);
      // Kept: the reported conversation.
      expect(
        (
          await prisma.message.findUniqueOrThrow({
            where: { id: reportedMessage.id },
          })
        ).body,
      ).toBe("Reported words");

      // Erased: own rows.
      for (const [label, count] of [
        [
          "media",
          prisma.mediaAsset.count({ where: { talentId: T.profileId } }),
        ],
        ["devices", prisma.deviceToken.count({ where: { userId: T.userId } })],
        [
          "credits",
          prisma.externalCredit.count({ where: { talentId: T.profileId } }),
        ],
        [
          "support",
          prisma.supportRequest.count({ where: { userId: T.userId } }),
        ],
        [
          "sessions",
          prisma.refreshToken.count({ where: { userId: T.userId } }),
        ],
      ] as const) {
        expect([label, await count]).toEqual([label, 0]);
      }
      // Kept: consent, audit, reports, block, verification verdict, ledgers.
      expect(
        await prisma.userConsent.count({ where: { userId: T.userId } }),
      ).toBe(1);
      expect(
        await prisma.auditLog.count({
          where: { action: "user.self_delete", subjectId: T.userId },
        }),
      ).toBe(1);
      expect(
        await prisma.report.count({ where: { reporterId: T.userId } }),
      ).toBe(1);
      expect(
        await prisma.talentProducerBlock.count({
          where: { talentId: T.profileId },
        }),
      ).toBe(1);
      const verification = await prisma.verification.findFirstOrThrow({
        where: { userId: T.userId },
      });
      expect(verification).toMatchObject({
        status: "APPROVED",
        documentKey: null,
        note: null,
        referenceNumber: null,
        taxIdNumber: null,
      });
      expect(verification.documentDeletedAt).not.toBeNull();
      expect(
        await prisma.planChange.count({ where: { userId: T.userId } }),
      ).toBe(1);
      const code = await prisma.referralCode.findFirstOrThrow({
        where: { ownerUserId: T.userId },
      });
      expect([code.status, code.ownerDeviceIds]).toEqual(["REVOKED", []]);

      // The tombstones.
      const user = await prisma.user.findUniqueOrThrow({
        where: { id: T.userId },
      });
      expect(user).toMatchObject({
        email: null,
        phone: null,
        fullName: null,
        passwordHash: null,
        role: "TALENT",
      });
      expect(user.erasedAt).not.toBeNull();
      expect(user.deletedAt).not.toBeNull();
      const profile = await prisma.talentProfile.findUniqueOrThrow({
        where: { id: T.profileId },
      });
      expect(profile).toMatchObject({
        displayName: "",
        bio: null,
        visibility: "HIDDEN",
        skills: [],
      });

      // Gone for good: no restore, and a second run has nothing to do.
      const admin = await adminToken();
      await request(server())
        .post(`/v1/admin/users/${T.userId}/restore`)
        .set("Authorization", `Bearer ${admin}`)
        .expect(409);
      expect(await erasure.eraseDueAccounts(later())).toBe(0);
      expect(await release.releaseDueHolds(later())).toBe(0);
    });

    it("erases a producer past 30 days: cancels the open offer with a notice, blanks their words outside kept conversations, clears the tax card's numbers", async () => {
      switches({ erasureEnabled: true });
      const w = await seed();
      const P = w.producer;
      const pToTalent = await prisma.message.create({
        data: {
          threadId: w.threadId,
          fromId: P.userId,
          toId: w.talent.userId,
          body: "Producer words",
        },
      });
      const talentToP = await prisma.message.create({
        data: {
          threadId: w.threadId,
          fromId: w.talent.userId,
          toId: P.userId,
          body: "Talent words",
        },
      });
      const pKept = await prisma.message.create({
        data: {
          threadId: w.acceptedThreadId,
          fromId: P.userId,
          toId: w.other.userId,
          body: "Call time is 7",
        },
      });
      // #84's copies kept for reports: an earlier version of an edited
      // message, and the text of one the producer deleted themselves.
      await prisma.messageEdit.create({
        data: { messageId: pToTalent.id, body: "Producer first words" },
      });
      const deletedAt = new Date(Date.now() - 60_000);
      const pDeleted = await prisma.message.create({
        data: {
          threadId: w.threadId,
          fromId: P.userId,
          toId: w.talent.userId,
          body: "",
          deletedAt,
          deletedBody: "Words taken back",
        },
      });
      await prisma.messageEdit.create({
        data: { messageId: pKept.id, body: "Call time is 6" },
      });
      const draft = await prisma.project.create({
        data: {
          producerId: P.profileId,
          title: "Never published",
          type: "FILM",
          description: "A draft nobody ever saw, long enough.",
          city: "Cairo",
          governorate: "Cairo",
          status: "DRAFT",
        },
      });
      await prisma.applicationNote.create({
        data: {
          applicationId: w.shortlistedId,
          authorUserId: P.userId,
          body: "Strong read",
        },
      });
      await prisma.savedTalent.create({
        data: { producerId: P.profileId, talentId: w.talent.profileId },
      });
      const taxCard = await prisma.verification.create({
        data: {
          userId: P.userId,
          kind: "TAX_ID",
          status: "APPROVED",
          taxIdNumber: "123456789",
          referenceNumber: "CR-42",
          reviewedAt: new Date(),
        },
      });

      await confirm(P, { method: "PASSWORD", password: PASSWORD }).expect(200);
      expect(await erasure.eraseDueAccounts(later())).toBe(1);

      const offer = await prisma.booking.findUniqueOrThrow({
        where: { id: w.issuedId },
      });
      expect([offer.status, offer.heldAt]).toEqual(["CANCELLED", null]);
      const notice = await eventually(
        () =>
          prisma.notification.findFirst({
            where: { userId: w.talent.userId, type: "BOOKING_CANCELLED" },
          }),
        (n) => n !== null,
      );
      expect(notice).not.toBeNull();

      const bodies = await prisma.message.findMany({
        where: { id: { in: [pToTalent.id, talentToP.id, pKept.id] } },
      });
      const byId = new Map(bodies.map((m) => [m.id, m.body]));
      expect(byId.get(pToTalent.id)).toBe("");
      expect(byId.get(talentToP.id)).toBe("Talent words");
      expect(byId.get(pKept.id)).toBe("Call time is 7");

      // Outside kept conversations their messages read as deleted, and the
      // report copies (earlier versions, deleted text) are gone; in the
      // kept conversation they stay as evidence.
      const blanked = await prisma.message.findUniqueOrThrow({
        where: { id: pToTalent.id },
      });
      expect(blanked.deletedAt).not.toBeNull();
      expect(blanked.deletedBody).toBeNull();
      const takenBack = await prisma.message.findUniqueOrThrow({
        where: { id: pDeleted.id },
      });
      expect([takenBack.body, takenBack.deletedBody]).toEqual(["", null]);
      expect(takenBack.deletedAt?.getTime()).toBe(deletedAt.getTime());
      expect(
        await prisma.messageEdit.count({
          where: { messageId: { in: [pToTalent.id, pDeleted.id] } },
        }),
      ).toBe(0);
      expect(
        await prisma.messageEdit.count({ where: { messageId: pKept.id } }),
      ).toBe(1);
      const talentsOwn = await prisma.message.findUniqueOrThrow({
        where: { id: talentToP.id },
      });
      expect(talentsOwn.deletedAt).toBeNull();

      // The published project stays (closed): other people's records hang
      // on it. The draft goes.
      const project = await prisma.project.findUniqueOrThrow({
        where: { id: w.projectId },
      });
      expect([project.status, project.heldAt]).toEqual(["CLOSED", null]);
      expect(await prisma.project.count({ where: { id: draft.id } })).toBe(0);
      expect(
        await prisma.applicationNote.count({
          where: { authorUserId: P.userId },
        }),
      ).toBe(0);
      expect(
        await prisma.savedTalent.count({ where: { producerId: P.profileId } }),
      ).toBe(0);
      // The talents' own applications are theirs and stay.
      expect(
        await prisma.application.count({
          where: { id: { in: [w.submittedId, w.shortlistedId] } },
        }),
      ).toBe(2);
      const profile = await prisma.producerProfile.findUniqueOrThrow({
        where: { id: P.profileId },
      });
      expect(profile).toMatchObject({ companyName: "", logoUrl: null });
      // The verdict and its dates stay; the numbers go.
      const card = await prisma.verification.findUniqueOrThrow({
        where: { id: taxCard.id },
      });
      expect(card).toMatchObject({
        kind: "TAX_ID",
        status: "APPROVED",
        taxIdNumber: null,
        referenceNumber: null,
        reviewedAt: taxCard.reviewedAt,
      });
    });

    it("an account restored before the run is not erased", async () => {
      switches({ erasureEnabled: true });
      const w = await seed();
      await confirm(w.talent, {
        method: "PASSWORD",
        password: PASSWORD,
      }).expect(200);
      await doorRequest("/v1/auth/password/login", {
        email: w.talent.email,
        password: PASSWORD,
      }).expect(200);
      expect(await erasure.eraseDueAccounts(later())).toBe(0);
      expect(
        (
          await prisma.user.findUniqueOrThrow({
            where: { id: w.talent.userId },
          })
        ).email,
      ).toBe(w.talent.email);
    });
  });
});
