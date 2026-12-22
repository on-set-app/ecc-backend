// =============================================================================
// UX phase B7 — guardian-managed minors behind GUARDIAN_MINORS, end to end
// against a real Postgres (docs/ux-phase/B7-guardian-minors.md).
//   switch off   every route answers as before; a guardian-managed profile
//                reaches nobody; roles for minors stay refused.
//   switch on    sign up → GUARDIAN → setup with the tick → consent pending
//                (invisible) → the guardian's ID approved → visible to
//                verified producers only → KID role → apply → thread with
//                the guardian → offer → accepted.
//   on → off     the existing rows stay; nothing new; the child drops out.
// Two apps share the database: one on the default environment (off), one
// with GUARDIAN_MINORS=on. The on → off tests flip the second one's switch.
// =============================================================================
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import { join } from "node:path";

import request from "supertest";

import type { Prisma } from "@prisma/client";

import { AppConfigService } from "../../src/config/config.service";
import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { DiscoveryService } from "../../src/modules/discovery/discovery.service";
import { GuardianMinors } from "../../src/modules/guardian/guardian-minors";
import { createTestApp, type TestApp } from "../helpers/test-app";

interface Party {
  userId: string;
  token: string;
}
interface Producer extends Party {
  producerId: string;
}
interface Talent extends Party {
  talentId: string;
}
interface Guardian extends Party {
  childId: string;
}

const MIGRATION_SQL = readFileSync(
  join(
    __dirname,
    "../../prisma/migrations/20261221170000_ux_b7_guardian_minors/migration.sql",
  ),
  "utf8",
);

const DAY = 86_400_000;
const V = "2026-12-21";
const GUARDIAN_TICK = { kind: "GUARDIAN_CONSENT", version: V };

/** A date of birth `years` years ago (UTC midnight, a month back). */
function bornYearsAgo(years: number): string {
  const d = new Date();
  d.setUTCFullYear(d.getUTCFullYear() - years);
  d.setUTCMonth(d.getUTCMonth() - 1);
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}

const CHILD = {
  guardianName: "Guardian One",
  displayName: "Child One",
  dob: bornYearsAgo(9),
  gender: "FEMALE",
  governorate: "Cairo",
  consents: [GUARDIAN_TICK],
};

describe("integration — guardian-managed minors (UX B7)", () => {
  let off: TestApp;
  let on: TestApp;
  let prisma: PrismaService;
  let tokens: TokenService;
  let offServer: Server;
  let onServer: Server;
  let phoneSeq = 0;

  beforeAll(async () => {
    off = await createTestApp();
    const config = AppConfigService.fromProcessEnv({
      ...process.env,
      GUARDIAN_MINORS: "on",
    });
    on = await createTestApp((b) =>
      b.overrideProvider(AppConfigService).useValue(config),
    );
    prisma = off.app.get(PrismaService);
    tokens = off.app.get(TokenService);
    offServer = off.app.getHttpServer() as Server;
    onServer = on.app.getHttpServer() as Server;
  });

  afterAll(async () => {
    await on.close();
    await off.close();
  });

  beforeEach(async () => {
    await off.app.get(RedisService).getClient().flushdb();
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

  afterEach(() => {
    jest.restoreAllMocks();
  });

  // ---------------------------------------------------------------------------
  // Seeding
  // ---------------------------------------------------------------------------

  const nextPhone = () => `+2019${String(++phoneSeq).padStart(8, "0")}`;
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function tokenFor(
    userId: string,
    role: "TALENT" | "PRODUCER" | "ADMIN",
  ) {
    return (await tokens.issuePair({ userId, role })).accessToken;
  }

  async function makeUser(
    role: "TALENT" | "PRODUCER" | "ADMIN",
    data: Partial<Prisma.UserUncheckedCreateInput> = {},
  ): Promise<Party> {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        role,
        roleConfirmedAt: new Date(),
        locale: "en",
        ...data,
      },
    });
    return { userId: user.id, token: await tokenFor(user.id, role) };
  }

  async function makeProducer(
    data: Partial<Prisma.ProducerProfileUncheckedCreateInput> = {},
  ): Promise<Producer> {
    const user = await makeUser("PRODUCER");
    const profile = await prisma.producerProfile.create({
      data: {
        userId: user.userId,
        companyName: "Nile Studio",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified: true,
        canSearchTalent: true,
        ...data,
      },
    });
    return { ...user, producerId: profile.id };
  }

  async function makeTalent(
    data: Partial<Prisma.TalentProfileUncheckedCreateInput> = {},
  ): Promise<Talent> {
    const party = await makeUser("TALENT");
    const talent = await prisma.talentProfile.create({
      data: {
        userId: party.userId,
        displayName: `Talent ${phoneSeq}`,
        dob: new Date("1995-06-15T00:00:00.000Z"),
        gender: "FEMALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR"],
        languages: [],
        skills: [],
        dialects: [],
        ...data,
      },
    });
    return { ...party, talentId: talent.id };
  }

  /** A guardian account with its child's profile, written as setup writes it. */
  async function seedGuardian(
    consent: "PENDING" | "APPROVED" = "APPROVED",
  ): Promise<Guardian> {
    const party = await makeUser("TALENT", { accountType: "KID_TALENT" });
    const child = await prisma.talentProfile.create({
      data: {
        userId: party.userId,
        displayName: `Child ${phoneSeq}`,
        dob: new Date(bornYearsAgo(10)),
        gender: "FEMALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR"],
        languages: [],
        skills: [],
        dialects: [],
        isMinor: true,
        guardianName: "Seeded Guardian",
        guardianSetupAt: new Date(),
        guardianConsentStatus: consent,
      },
    });
    return { ...party, childId: child.id };
  }

  type RoleSeed = {
    ageGroup?: "ADULT" | "KID";
    ageMin?: number;
    ageMax?: number;
  };

  async function makeProject(
    producerId: string,
    status: "DRAFT" | "PUBLISHED",
    roles: RoleSeed[] = [{ ageMin: 25, ageMax: 40 }],
  ): Promise<{ projectId: string; roleIds: string[] }> {
    const project = await prisma.project.create({
      data: {
        producerId,
        title: "Cairo Nights",
        type: "FILM",
        description: "A feature film shooting in Cairo next spring.",
        city: "Cairo",
        governorate: "Cairo",
        status,
        rolesFrozen: status === "PUBLISHED",
        shootStart: new Date(Date.now() + 30 * DAY),
        applyDeadline: new Date(Date.now() + 14 * DAY),
        ...(status === "PUBLISHED"
          ? {
              moderatedBy: "admin-user-id",
              moderatedAt: new Date(),
              firstPublishedAt: new Date(),
            }
          : {}),
      },
    });
    const roleIds: string[] = [];
    for (const [i, seed] of roles.entries()) {
      const role = await prisma.role.create({
        data: {
          projectId: project.id,
          title: `Role ${i + 1}`,
          category: "ACTOR",
          categories: ["ACTOR"],
          headcount: 1,
          gender: "FEMALE",
          payStatus: "PAID",
          payAmountEgp: 5000,
          description: "A role description long enough.",
          ...seed,
        },
      });
      roleIds.push(role.id);
    }
    return { projectId: project.id, roleIds };
  }

  const http = (server: Server) => request(server);

  async function searchIds(server: Server, token: string): Promise<string[]> {
    const res = await http(server)
      .get("/v1/talents?limit=50")
      .set(auth(token))
      .expect(200);
    return (res.body.items as Array<{ id: string }>).map((i) => i.id);
  }

  async function feedIds(server: Server, token: string): Promise<string[]> {
    const res = await http(server)
      .get("/v1/discover/roles?limit=50")
      .set(auth(token))
      .expect(200);
    return (res.body.items as Array<{ id: string }>).map((i) => i.id);
  }

  const apply = (server: Server, token: string, roleId: string) =>
    http(server)
      .post(`/v1/roles/${roleId}/applications`)
      .set(auth(token))
      .send({});

  const addRole = (
    server: Server,
    token: string,
    projectId: string,
    body: Record<string, unknown>,
  ) =>
    http(server)
      .post(`/v1/projects/${projectId}/roles`)
      .set(auth(token))
      .send({
        title: "Young lead",
        gender: "FEMALE",
        category: "ACTOR",
        payStatus: "PAID",
        description: "A role description long enough.",
        ...body,
      });

  /** A typeless account, as a sign-up without a type leaves it. */
  async function typelessAccount(): Promise<Party> {
    return makeUser("TALENT", { roleConfirmedAt: null });
  }

  /** Approve the account holder's talent ID as an admin would. */
  async function approveId(server: Server, userId: string): Promise<void> {
    const admin = await makeUser("ADMIN");
    const v = await prisma.verification.create({
      data: {
        userId,
        kind: "NATIONAL_ID",
        documentKey: `private/identity/${userId}/front.jpg`,
      },
    });
    await http(server)
      .post(`/v1/admin/verifications/${v.id}/approve`)
      .set(auth(admin.token))
      .send({})
      .expect(200);
  }

  async function waitFor<T>(
    read: () => Promise<T | null>,
    what: string,
  ): Promise<T> {
    for (let i = 0; i < 50; i += 1) {
      const found = await read();
      if (found !== null) return found;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`timed out waiting for ${what}`);
  }

  // ===========================================================================
  // The migration: additive only
  // ===========================================================================

  describe("migration", () => {
    it("sets the lock timeout first and rewrites no stored value", () => {
      const statements = MIGRATION_SQL.split("\n")
        .filter((line) => !line.startsWith("--") && line.trim() !== "")
        .join("\n")
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean);
      expect(statements[0]).toBe("SET lock_timeout = '5s'");
      for (const statement of statements) {
        expect(statement).not.toMatch(/\b(UPDATE|INSERT|DELETE)\b/i);
      }
    });

    it("adds the two values and a column every existing row reads as NULL", async () => {
      const values = await prisma.$queryRaw<Array<{ value: string }>>`
        SELECT e.enumlabel AS value FROM pg_enum e
        JOIN pg_type t ON t.oid = e.enumtypid
        WHERE t.typname IN ('ConsentDoc', 'ConsentContextType')`;
      expect(values.map((v) => v.value)).toEqual(
        expect.arrayContaining(["GUARDIAN_CONSENT", "TALENT_PROFILE"]),
      );
      // A profile written as before (no column given) is not guardian-managed.
      const legacy = await makeTalent({
        isMinor: true,
        dob: new Date(bornYearsAgo(15)),
        guardianConsentStatus: "APPROVED",
      });
      const row = await prisma.talentProfile.findUniqueOrThrow({
        where: { id: legacy.talentId },
      });
      expect(row.guardianSetupAt).toBeNull();
    });
  });

  // ===========================================================================
  // Switch off (the default): nothing changes for any caller
  // ===========================================================================

  describe("switch off", () => {
    it("GET /v1/public/features says off, anonymously and cacheably", async () => {
      const res = await http(offServer).get("/v1/public/features").expect(200);
      expect(res.body).toEqual({ guardianMinors: false });
      expect(res.headers["cache-control"]).toBe("public, max-age=60");
    });

    it("GUARDIAN is refused with the B1 answer and writes nothing", async () => {
      const typeless = await typelessAccount();
      const res = await http(offServer)
        .post("/v1/auth/account-type")
        .set(auth(typeless.token))
        .send({ type: "GUARDIAN" })
        .expect(403);
      expect(res.body.code).toBe("ACCOUNT_TYPE_UNAVAILABLE");
      expect(res.body.params).toEqual({ type: "GUARDIAN" });
      const user = await prisma.user.findUniqueOrThrow({
        where: { id: typeless.userId },
      });
      expect(user).toMatchObject({ roleConfirmedAt: null, accountType: null });
    });

    it("guardian setup is 403 ACCOUNT_TYPE_UNAVAILABLE after 401 and the role check", async () => {
      await http(offServer)
        .post("/v1/talents/me/guardian-setup")
        .send(CHILD)
        .expect(401);
      const producer = await makeProducer();
      await http(offServer)
        .post("/v1/talents/me/guardian-setup")
        .set(auth(producer.token))
        .send(CHILD)
        .expect(403);
      const kid = await makeUser("TALENT", { accountType: "KID_TALENT" });
      // Refused before the body is read: an invalid body gets the same 403.
      for (const body of [CHILD, {}]) {
        const res = await http(offServer)
          .post("/v1/talents/me/guardian-setup")
          .set(auth(kid.token))
          .send(body)
          .expect(403);
        expect(res.body.code).toBe("ACCOUNT_TYPE_UNAVAILABLE");
        expect(res.body.params).toEqual({ type: "GUARDIAN" });
      }
      expect(await prisma.talentProfile.count()).toBe(0);
    });

    it("a KID role and an under-18 range are refused as today", async () => {
      const producer = await makeProducer();
      const { projectId } = await makeProject(producer.producerId, "DRAFT", []);
      const kid = await addRole(offServer, producer.token, projectId, {
        ageGroup: "KID",
        ageMin: 8,
        ageMax: 12,
      }).expect(400);
      expect(kid.body.code).toBe("VALIDATION_FAILED");
      const young = await addRole(offServer, producer.token, projectId, {
        ageMin: 8,
        ageMax: 12,
      }).expect(400);
      expect(young.body.code).toBe("ROLE_AGE_BELOW_ADULT");
      expect(await prisma.role.count()).toBe(0);
    });

    it("a guardian-managed child is never listed or opened; an approved legacy minor still is", async () => {
      const producer = await makeProducer();
      const guardian = await seedGuardian("APPROVED");
      const legacy = await makeTalent({
        isMinor: true,
        dob: new Date(bornYearsAgo(15)),
        guardianConsentStatus: "APPROVED",
      });
      const adult = await makeTalent();

      const found = await searchIds(offServer, producer.token);
      expect(found).toEqual(
        expect.arrayContaining([legacy.talentId, adult.talentId]),
      );
      expect(found).not.toContain(guardian.childId);

      for (const path of [
        `/v1/talents/${guardian.childId}`,
        `/v1/public/talents/${guardian.childId}`,
      ]) {
        const res = await http(offServer)
          .get(path)
          .set(auth(producer.token))
          .expect(404);
        expect(res.body.code).toBe("TALENT_PROFILE_UNAVAILABLE");
      }
      await http(offServer)
        .get(`/v1/talents/${legacy.talentId}`)
        .set(auth(producer.token))
        .expect(200);
    });

    // B7 review, nits (b) and (d): pinned as they are, switch off.
    it("shareable and the admin read: an approved legacy minor as before; a guardian-managed child nowhere", async () => {
      const producer = await makeProducer();
      const admin = await makeUser("ADMIN");
      const guardian = await seedGuardian("APPROVED");
      const legacy = await makeTalent({
        isMinor: true,
        dob: new Date(bornYearsAgo(15)),
        guardianConsentStatus: "APPROVED",
        visibility: "PUBLIC",
      });

      const asProducer = await http(offServer)
        .get(`/v1/talents/${legacy.talentId}`)
        .set(auth(producer.token))
        .expect(200);
      expect(asProducer.body.shareable).toBe(true);
      expect(asProducer.body).not.toHaveProperty("guardianManaged");
      const asAdmin = await http(offServer)
        .get(`/v1/talents/${legacy.talentId}`)
        .set(auth(admin.token))
        .expect(200);
      expect(asAdmin.body.shareable).toBe(true);
      await http(offServer).get(`/v1/talents/${legacy.talentId}`).expect(200);

      for (const token of [producer.token, admin.token, undefined]) {
        const req = http(offServer).get(`/v1/talents/${guardian.childId}`);
        const res = await (token ? req.set(auth(token)) : req).expect(404);
        expect(res.body).not.toHaveProperty("shareable");
      }
    });

    it("a child cannot apply; the role and the answers are today's", async () => {
      const producer = await makeProducer();
      const guardian = await seedGuardian("APPROVED");
      const { roleIds } = await makeProject(producer.producerId, "PUBLISHED", [
        { ageMin: 25, ageMax: 40 },
        { ageGroup: "KID", ageMin: 8, ageMax: 12 },
      ]);
      const [adultRole, kidRole] = roleIds;

      const res = await apply(offServer, guardian.token, adultRole).expect(403);
      expect(res.body.code).toBe("APPLICATION_NOT_ALLOWED");
      expect(res.body.params ?? {}).not.toHaveProperty("reason");

      // A KID role is a legacy minor role: closed to applications, and
      // listed as today until the close-minor-roles script closes it.
      const adult = await makeTalent();
      const kid = await apply(offServer, adult.token, kidRole);
      expect(kid.status).toBe(409);
      expect(kid.body.code).toBe("ROLE_NOT_OPEN");
      expect((await feedIds(offServer, adult.token)).sort()).toEqual(
        [adultRole, kidRole].sort(),
      );
    });

    it("talent profile save: a child's dob is refused and a KID_TALENT account saves an adult profile, as today", async () => {
      const body = {
        displayName: "Someone Adult",
        dob: "1990-01-01T00:00:00.000Z",
        gender: "FEMALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR"],
      };
      // An account typed KID_TALENT before the adults-only rule: no setup
      // detour with the switch off.
      const kid = await makeUser("TALENT", { accountType: "KID_TALENT" });
      const child = await http(offServer)
        .post("/v1/talents/me")
        .set(auth(kid.token))
        .send({ ...body, dob: bornYearsAgo(12) })
        .expect(400);
      expect(child.body.code).toBe("VALIDATION_FAILED");

      const made = await http(offServer)
        .post("/v1/talents/me")
        .set(auth(kid.token))
        .send(body)
        .expect(201);
      const saved = await http(offServer)
        .patch("/v1/talents/me")
        .set(auth(kid.token))
        .send({ bio: "Stage and screen." })
        .expect(200);
      for (const view of [made.body, saved.body]) {
        expect(view).not.toHaveProperty("guardianManaged");
        expect(view).not.toHaveProperty("guardianName");
        expect(view).not.toHaveProperty("guardianConsentStatus");
      }
      const row = await prisma.talentProfile.findUniqueOrThrow({
        where: { id: made.body.id as string },
      });
      expect(row).toMatchObject({ isMinor: false, guardianSetupAt: null });

      // An adult who applies gets no new key in the answer either.
      const producer = await makeProducer();
      const { roleIds } = await makeProject(producer.producerId, "PUBLISHED");
      const applied = await apply(offServer, kid.token, roleIds[0]).expect(201);
      expect(applied.body).not.toHaveProperty("guardianManaged");
      const list = await http(offServer)
        .get("/v1/talents?limit=50")
        .set(auth(producer.token))
        .expect(200);
      expect(list.body.items[0]).not.toHaveProperty("guardianManaged");
    });

    it("the session user of a KID_TALENT account carries no guardian flag", async () => {
      const kid = await makeUser("TALENT", { accountType: "KID_TALENT" });
      const res = await http(offServer)
        .get("/v1/me")
        .set(auth(kid.token))
        .expect(200);
      expect(res.body).not.toHaveProperty("guardian");
    });
  });

  // ===========================================================================
  // Switch on: the whole flow
  // ===========================================================================

  describe("switch on", () => {
    it("GET /v1/public/features says on", async () => {
      const res = await http(onServer).get("/v1/public/features").expect(200);
      expect(res.body).toEqual({ guardianMinors: true });
    });

    it("sign-up to booking: GUARDIAN, setup, pending, ID approved, KID role, apply, thread, offer", async () => {
      // 1. A typeless account chooses GUARDIAN.
      const typeless = await typelessAccount();
      const typed = await http(onServer)
        .post("/v1/auth/account-type")
        .set(auth(typeless.token))
        .send({ type: "GUARDIAN" })
        .expect(200);
      expect(typed.body.user).toMatchObject({
        role: "TALENT",
        roleConfirmed: true,
        guardian: true,
      });
      const guardianToken = typed.body.accessToken as string;
      expect(
        await prisma.user.findUniqueOrThrow({
          where: { id: typeless.userId },
        }),
      ).toMatchObject({ role: "TALENT", accountType: "KID_TALENT" });
      const me = await http(onServer)
        .get("/v1/me")
        .set(auth(guardianToken))
        .expect(200);
      expect(me.body.guardian).toBe(true);

      // 2. The adult profile create is not this account's way in.
      const adultCreate = await http(onServer)
        .post("/v1/talents/me")
        .set(auth(guardianToken))
        .send({
          displayName: "Someone",
          dob: "1990-01-01T00:00:00.000Z",
          gender: "FEMALE",
          city: "Cairo",
          governorate: "Cairo",
          categories: ["ACTOR"],
        });
      expect(adultCreate.status).toBe(409);
      expect(adultCreate.body.code).toBe("GUARDIAN_SETUP_REQUIRED");

      // 3. Setup: the tick and a child's date of birth are required.
      const setup = (body: Record<string, unknown>) =>
        http(onServer)
          .post("/v1/talents/me/guardian-setup")
          .set(auth(guardianToken))
          .send(body);
      const noTick = await setup({ ...CHILD, consents: [] }).expect(400);
      expect(noTick.body.code).toBe("CONSENT_REQUIRED");
      expect(noTick.body.params.field).toBe("consents");
      const adultDob = await setup({
        ...CHILD,
        dob: bornYearsAgo(20),
      }).expect(400);
      expect(adultDob.body.code).toBe("GUARDIAN_CHILD_AGE_INVALID");
      expect(await prisma.talentProfile.count()).toBe(0);

      const made = await setup(CHILD).expect(201);
      expect(made.body).toMatchObject({
        displayName: CHILD.displayName,
        guardianManaged: true,
        guardianName: CHILD.guardianName,
        guardianConsentStatus: "PENDING",
      });
      const childId = made.body.id as string;
      const child = await prisma.talentProfile.findUniqueOrThrow({
        where: { id: childId },
      });
      expect(child).toMatchObject({
        isMinor: true,
        slug: null,
        guardianConsentStatus: "PENDING",
      });
      expect(child.guardianSetupAt).not.toBeNull();
      const ticks = await prisma.userConsent.findMany({
        where: { userId: typeless.userId, doc: "GUARDIAN_CONSENT" },
      });
      expect(ticks).toHaveLength(1);
      expect(ticks[0]).toMatchObject({
        version: V,
        contextType: "TALENT_PROFILE",
        contextId: childId,
      });

      // The same setup again answers 200; another child is a conflict.
      const again = await setup(CHILD).expect(200);
      expect(again.body.id).toBe(childId);
      const other = await setup({
        ...CHILD,
        displayName: "Another Child",
      }).expect(409);
      expect(other.body.code).toBe("TALENT_PROFILE_EXISTS");
      expect(
        await prisma.userConsent.count({
          where: { userId: typeless.userId, doc: "GUARDIAN_CONSENT" },
        }),
      ).toBe(1);

      // 4. Pending: no producer finds or opens the profile.
      const producer = await makeProducer({
        verificationExpiresAt: new Date(Date.now() + 300 * DAY),
      });
      expect(await searchIds(onServer, producer.token)).not.toContain(childId);
      await http(onServer)
        .get(`/v1/talents/${childId}`)
        .set(auth(producer.token))
        .expect(404);

      // 5. The guardian's own ID is approved: the consent follows.
      await approveId(onServer, typeless.userId);
      const own = await http(onServer)
        .get("/v1/talents/me")
        .set(auth(guardianToken))
        .expect(200);
      expect(own.body.guardianConsentStatus).toBe("APPROVED");

      // 6. A verified producer finds and opens it, marked, without the
      //    guardian's name.
      const searched = await http(onServer)
        .get("/v1/talents?limit=50")
        .set(auth(producer.token))
        .expect(200);
      const row = (
        searched.body.items as Array<{ id: string; guardianManaged?: boolean }>
      ).find((r) => r.id === childId);
      expect(row?.guardianManaged).toBe(true);
      const opened = await http(onServer)
        .get(`/v1/talents/${childId}`)
        .set(auth(producer.token))
        .expect(200);
      expect(opened.body.guardianManaged).toBe(true);
      expect(opened.body).not.toHaveProperty("guardianName");
      // The shipped app opens profiles through the public route with its
      // token: same answer.
      const viaPublic = await http(onServer)
        .get(`/v1/public/talents/${childId}`)
        .set(auth(producer.token))
        .expect(200);
      expect(viaPublic.body.guardianManaged).toBe(true);

      // 7. The verified producer adds a KID role; it is published.
      const { projectId, roleIds } = await makeProject(
        producer.producerId,
        "DRAFT",
        [{ ageMin: 25, ageMax: 40 }],
      );
      const [adultRole] = roleIds;
      const kidRes = await addRole(onServer, producer.token, projectId, {
        ageGroup: "KID",
        ageMin: 8,
        ageMax: 12,
      }).expect(201);
      const kidRole = kidRes.body.id as string;
      await prisma.project.update({
        where: { id: projectId },
        data: {
          status: "PUBLISHED",
          rolesFrozen: true,
          moderatedBy: "admin-user-id",
          moderatedAt: new Date(),
        },
      });

      // 8. The child's feed lists the KID role only; an adult's never does.
      expect(await feedIds(onServer, guardianToken)).toEqual([kidRole]);
      const adult = await makeTalent();
      expect(await feedIds(onServer, adult.token)).toEqual([adultRole]);
      await http(onServer)
        .get(`/v1/discover/roles/${kidRole}`)
        .set(auth(adult.token))
        .expect(404);

      // 9. Apply: the child to the KID role; not across the age groups.
      const toAdultRole = await apply(onServer, guardianToken, adultRole);
      expect(toAdultRole.status).toBe(403);
      expect(toAdultRole.body).toMatchObject({
        code: "APPLICATION_NOT_ALLOWED",
        params: { reason: "ROLE_FOR_ADULTS" },
      });
      const adultToKid = await apply(onServer, adult.token, kidRole);
      expect(adultToKid.status).toBe(403);
      expect(adultToKid.body.params).toEqual({ reason: "ROLE_FOR_MINORS" });
      const applied = await apply(onServer, guardianToken, kidRole).expect(201);
      const applicationId = applied.body.id as string;

      // 10. The producer sees the applicant marked.
      const list = await http(onServer)
        .get(`/v1/projects/${projectId}/applications`)
        .set(auth(producer.token))
        .expect(200);
      expect(list.body.items[0].talent).toMatchObject({
        id: childId,
        isMinor: true,
        guardianManaged: true,
      });

      // 11. Shortlist opens a thread; the producer writes to the guardian.
      await http(onServer)
        .post(`/v1/applications/${applicationId}/shortlist`)
        .set(auth(producer.token))
        .send({})
        .expect(200);
      const thread = await waitFor(
        () => prisma.thread.findFirst({ where: { applicationId } }),
        "the thread",
      );
      const inbox = await http(onServer)
        .get("/v1/threads/me")
        .set(auth(producer.token))
        .expect(200);
      expect(inbox.body.items[0]).toMatchObject({
        id: thread.id,
        counterparty: {
          role: "TALENT",
          profileId: childId,
          guardianManaged: true,
          guardianName: CHILD.guardianName,
        },
      });
      await http(onServer)
        .post(`/v1/threads/${thread.id}/messages`)
        .set(auth(guardianToken))
        .send({ body: "Thank you, we are interested." })
        .expect(201);
      // The guardian's own view of the thread is unchanged.
      const guardianInbox = await http(onServer)
        .get("/v1/threads/me")
        .set(auth(guardianToken))
        .expect(200);
      expect(guardianInbox.body.items[0].counterparty).not.toHaveProperty(
        "guardianManaged",
      );

      // 12. Offer and acceptance.
      const offer = await http(onServer)
        .post(`/v1/applications/${applicationId}/book`)
        .set(auth(producer.token))
        .send({})
        .expect(201);
      // Mario's pick (2026-12-22): the owner's badge lapses after the offer
      // was made; the guardian cannot accept it until the owner re-verifies.
      await prisma.producerProfile.update({
        where: { id: producer.producerId },
        data: { verificationExpiresAt: new Date(Date.now() - DAY) },
      });
      const refused = await http(onServer)
        .post(`/v1/bookings/${offer.body.id}/accept`)
        .set(auth(guardianToken))
        .send({})
        .expect(403);
      expect(refused.body).toMatchObject({
        code: "BOOKING_NOT_ALLOWED",
        params: { reason: "OWNER_NOT_VERIFIED" },
      });
      expect(
        (
          await prisma.booking.findUniqueOrThrow({
            where: { id: offer.body.id },
          })
        ).status,
      ).toBe("ISSUED");
      await prisma.producerProfile.update({
        where: { id: producer.producerId },
        data: { verificationExpiresAt: new Date(Date.now() + 300 * DAY) },
      });
      await http(onServer)
        .post(`/v1/bookings/${offer.body.id}/accept`)
        .set(auth(guardianToken))
        .send({})
        .expect(200);
      expect(
        (
          await prisma.booking.findUniqueOrThrow({
            where: { id: offer.body.id },
          })
        ).status,
      ).toBe("ACCEPTED");
    });

    it("two setups at once make one profile: one 201, the rest 200", async () => {
      const typeless = await typelessAccount();
      const typed = await http(onServer)
        .post("/v1/auth/account-type")
        .set(auth(typeless.token))
        .send({ type: "GUARDIAN" })
        .expect(200);
      const token = typed.body.accessToken as string;

      const responses = await Promise.all(
        Array.from({ length: 4 }, () =>
          http(onServer)
            .post("/v1/talents/me/guardian-setup")
            .set(auth(token))
            .send(CHILD),
        ),
      );
      const statuses = responses.map((r) => r.status).sort();
      expect(statuses).toEqual([200, 200, 200, 201]);
      expect(new Set(responses.map((r) => r.body.id)).size).toBe(1);
      expect(
        await prisma.talentProfile.count({
          where: { userId: typeless.userId },
        }),
      ).toBe(1);
      expect(
        await prisma.userConsent.count({
          where: { userId: typeless.userId, doc: "GUARDIAN_CONSENT" },
        }),
      ).toBe(1);
    });
  });

  // ===========================================================================
  // Switch on: who may do what
  // ===========================================================================

  describe("switch on: permissions", () => {
    it("an adult talent account cannot run guardian setup", async () => {
      const adult = await makeUser("TALENT", { accountType: "ADULT_TALENT" });
      const res = await http(onServer)
        .post("/v1/talents/me/guardian-setup")
        .set(auth(adult.token))
        .send(CHILD)
        .expect(403);
      expect(res.body.code).toBe("GUARDIAN_ACCOUNT_REQUIRED");
    });

    it("GUARDIAN and TALENT are different types of the same account", async () => {
      const guardian = await seedGuardian();
      const res = await http(onServer)
        .post("/v1/auth/account-type")
        .set(auth(guardian.token))
        .send({ type: "TALENT" })
        .expect(409);
      expect(res.body).toMatchObject({
        code: "ACCOUNT_TYPE_ALREADY_SET",
        params: { type: "GUARDIAN" },
      });
      const adult = await makeTalent();
      const other = await http(onServer)
        .post("/v1/auth/account-type")
        .set(auth(adult.token))
        .send({ type: "GUARDIAN" })
        .expect(409);
      expect(other.body.params).toEqual({ type: "TALENT" });
    });

    it("an admin token is refused on the app routes", async () => {
      const admin = await makeUser("ADMIN");
      await http(onServer)
        .post("/v1/talents/me/guardian-setup")
        .set(auth(admin.token))
        .send(CHILD)
        .expect(403);
      const type = await http(onServer)
        .post("/v1/auth/account-type")
        .set(auth(admin.token))
        .send({ type: "GUARDIAN" });
      expect(type.status).toBeGreaterThanOrEqual(400);
      expect(type.status).toBeLessThan(500);
      expect(await prisma.talentProfile.count()).toBe(0);
    });

    it("an unverified or lapsed producer cannot create a KID role; a bad range is ROLE_KID_AGE_RANGE", async () => {
      for (const data of [
        { verified: false },
        { verificationExpiresAt: new Date(Date.now() - DAY) },
      ]) {
        const producer = await makeProducer(data);
        const { projectId } = await makeProject(
          producer.producerId,
          "DRAFT",
          [],
        );
        const res = await addRole(onServer, producer.token, projectId, {
          ageGroup: "KID",
          ageMin: 8,
          ageMax: 12,
        }).expect(403);
        expect(res.body.code).toBe("PRODUCER_NOT_VERIFIED");
      }
      const verified = await makeProducer();
      const { projectId } = await makeProject(verified.producerId, "DRAFT", []);
      for (const [ages, field] of [
        [{ ageMin: 8 }, "ageMax"],
        [{ ageMin: 10, ageMax: 18 }, "ageMax"],
      ] as const) {
        const res = await addRole(onServer, verified.token, projectId, {
          ageGroup: "KID",
          ...ages,
        }).expect(400);
        expect(res.body).toMatchObject({
          code: "ROLE_KID_AGE_RANGE",
          params: { field },
        });
      }
      // A role for adults keeps the adult rule.
      const adultRes = await addRole(onServer, verified.token, projectId, {
        ageMin: 10,
        ageMax: 14,
      }).expect(400);
      expect(adultRes.body.code).toBe("ROLE_AGE_BELOW_ADULT");
      // A patch turning a role for adults into a KID role checks its ages.
      const { roleIds } = await makeProject(verified.producerId, "DRAFT");
      const patch = await http(onServer)
        .patch(`/v1/roles/${roleIds[0]}`)
        .set(auth(verified.token))
        .send({ ageGroup: "KID" })
        .expect(400);
      expect(patch.body.params).toEqual({ field: "ageMax" });
      await http(onServer)
        .patch(`/v1/roles/${roleIds[0]}`)
        .set(auth(verified.token))
        .send({ ageGroup: "KID", ageMin: 6, ageMax: 9 })
        .expect(200);
      expect(await prisma.role.count({ where: { ageGroup: "KID" } })).toBe(1);
    });

    it("an unverified producer never finds or opens a child, nor invites one", async () => {
      const guardian = await seedGuardian("APPROVED");
      const unverified = await makeProducer({ verified: false });
      expect(await searchIds(onServer, unverified.token)).not.toContain(
        guardian.childId,
      );
      const res = await http(onServer)
        .get(`/v1/talents/${guardian.childId}`)
        .set(auth(unverified.token))
        .expect(404);
      expect(res.body.code).toBe("TALENT_PROFILE_UNAVAILABLE");
      const { roleIds } = await makeProject(
        unverified.producerId,
        "PUBLISHED",
        [
          { ageGroup: "KID", ageMin: 8, ageMax: 12 },
          { ageMin: 25, ageMax: 40 },
        ],
      );
      // B7 review: a KID role is not open while its owner is not verified
      // now, so the invitation is refused as for any closed role.
      const toKid = await http(onServer)
        .post("/v1/invitations")
        .set(auth(unverified.token))
        .send({ talentId: guardian.childId, roleId: roleIds[0] })
        .expect(403);
      expect(toKid.body).toMatchObject({
        code: "INVITATION_NOT_ALLOWED",
        params: { reason: "ROLE_NOT_OPEN" },
      });
      // On an open role the child is still not found (404), as before.
      await http(onServer)
        .post("/v1/invitations")
        .set(auth(unverified.token))
        .send({ talentId: guardian.childId, roleId: roleIds[1] })
        .expect(404);
      expect(await prisma.invitation.count()).toBe(0);
    });

    it("a verified producer invites a child to a KID role only", async () => {
      const guardian = await seedGuardian("APPROVED");
      const adult = await makeTalent();
      const producer = await makeProducer();
      const { roleIds } = await makeProject(producer.producerId, "PUBLISHED", [
        { ageMin: 25, ageMax: 40 },
        { ageGroup: "KID", ageMin: 8, ageMax: 12 },
      ]);
      const [adultRole, kidRole] = roleIds;
      const invite = (talentId: string, roleId: string) =>
        http(onServer)
          .post("/v1/invitations")
          .set(auth(producer.token))
          .send({ talentId, roleId });

      const wrong = await invite(guardian.childId, adultRole).expect(403);
      expect(wrong.body).toMatchObject({
        code: "INVITATION_NOT_ALLOWED",
        params: { reason: "AGE_GROUP_MISMATCH" },
      });
      const adultToKid = await invite(adult.talentId, kidRole).expect(403);
      expect(adultToKid.body.params).toEqual({ reason: "AGE_GROUP_MISMATCH" });
      await invite(guardian.childId, kidRole).expect(201);

      const sheet = await http(onServer)
        .get(`/v1/invitations/roles?talentId=${guardian.childId}`)
        .set(auth(producer.token))
        .expect(200);
      expect(sheet.body.canInvite).toBe(true);
      expect(
        (sheet.body.items as Array<{ roleId?: string; id?: string }>).map(
          (i) => i.roleId ?? i.id,
        ),
      ).toEqual([kidRole]);
    });

    it("a child without approved consent cannot apply and stays invisible", async () => {
      const guardian = await seedGuardian("PENDING");
      const producer = await makeProducer();
      const { roleIds } = await makeProject(producer.producerId, "PUBLISHED", [
        { ageGroup: "KID", ageMin: 8, ageMax: 12 },
      ]);
      const res = await apply(onServer, guardian.token, roleIds[0]).expect(403);
      expect(res.body.code).toBe("TALENT_MINOR_CONSENT_REQUIRED");
      expect(await searchIds(onServer, producer.token)).not.toContain(
        guardian.childId,
      );
    });

    it("anonymous, another talent and the slug route never reach a child; the owner always does", async () => {
      const guardian = await seedGuardian("APPROVED");
      const other = await makeTalent();
      await http(onServer)
        .get(`/v1/public/talents/${guardian.childId}`)
        .expect(404);
      await http(onServer).get(`/v1/talents/${guardian.childId}`).expect(404);
      await http(onServer)
        .get(`/v1/public/talents/${guardian.childId}`)
        .set(auth(other.token))
        .expect(404);
      const child = await prisma.talentProfile.findUniqueOrThrow({
        where: { id: guardian.childId },
      });
      expect(child.slug).toBeNull();
      // Even a slug written by hand does not open it.
      await prisma.talentProfile.update({
        where: { id: guardian.childId },
        data: { slug: "child-by-hand" },
      });
      await http(onServer)
        .get("/v1/public/talents/by-slug/child-by-hand")
        .expect(404);

      const own = await http(onServer)
        .get(`/v1/talents/${guardian.childId}`)
        .set(auth(guardian.token))
        .expect(200);
      expect(own.body).toMatchObject({
        guardianManaged: true,
        guardianName: "Seeded Guardian",
      });
      // Another account's PATCH /me edits its own profile, never the child's.
      await http(onServer)
        .patch("/v1/talents/me")
        .set(auth(other.token))
        .send({ displayName: "Renamed" })
        .expect(200);
      expect(
        (
          await prisma.talentProfile.findUniqueOrThrow({
            where: { id: guardian.childId },
          })
        ).displayName,
      ).toBe(child.displayName);
    });

    it("a client link never shows a child", async () => {
      const guardian = await seedGuardian("APPROVED");
      const adult = await makeTalent({ displayName: "Adult Applicant" });
      const producer = await makeProducer();
      const { projectId, roleIds } = await makeProject(
        producer.producerId,
        "PUBLISHED",
        [{ ageGroup: "KID", ageMin: 8, ageMax: 12 }],
      );
      const childApp = await prisma.application.create({
        data: {
          talentId: guardian.childId,
          roleId: roleIds[0],
          selectedMediaIds: [],
        },
      });
      const adultApp = await prisma.application.create({
        data: {
          talentId: adult.talentId,
          roleId: roleIds[0],
          selectedMediaIds: [],
        },
      });
      const link = await http(onServer)
        .post(`/v1/projects/${projectId}/client-links`)
        .set(auth(producer.token))
        .send({
          name: "Director cut",
          roleId: roleIds[0],
          applicationIds: [childApp.id, adultApp.id],
        })
        .expect(201);
      const page = await http(onServer)
        .get(new URL(link.body.url as string).pathname)
        .expect(200);
      expect(page.text).toContain("Adult Applicant");
      const child = await prisma.talentProfile.findUniqueOrThrow({
        where: { id: guardian.childId },
      });
      expect(page.text).not.toContain(child.displayName);
    });
  });

  // ===========================================================================
  // Switch on: B7 review — the owner's badge is read now; legacy KID roles
  // ===========================================================================

  describe("switch on: the owner's verification, read now (B7 review)", () => {
    const LAPSED = () => ({
      verificationExpiresAt: new Date(Date.now() - DAY),
    });
    const RENEWED = () => ({
      verificationExpiresAt: new Date(Date.now() + 300 * DAY),
    });
    const setBadge = (
      producerId: string,
      data: Prisma.ProducerProfileUpdateInput,
    ) => prisma.producerProfile.update({ where: { id: producerId }, data });

    it("a lapsed owner's KID role leaves the feed, refuses apply, invite and offer; the applicant list stays readable", async () => {
      const producer = await makeProducer(RENEWED());
      const { projectId, roleIds } = await makeProject(
        producer.producerId,
        "PUBLISHED",
        [
          { ageGroup: "KID", ageMin: 8, ageMax: 12 },
          { ageMin: 25, ageMax: 40 },
        ],
      );
      const [kidRole, adultRole] = roleIds;
      const first = await seedGuardian("APPROVED");
      const second = await seedGuardian("APPROVED");
      const adult = await makeTalent();

      // Verified: listed and open.
      expect(await feedIds(onServer, first.token)).toEqual([kidRole]);
      const applied = await apply(onServer, first.token, kidRole).expect(201);
      const applicationId = applied.body.id as string;

      // The badge lapses after the role was written.
      await setBadge(producer.producerId, LAPSED());

      // Feed and role detail: gone for children; an adult's are unchanged.
      expect(await feedIds(onServer, second.token)).toEqual([]);
      await http(onServer)
        .get(`/v1/discover/roles/${kidRole}`)
        .set(auth(second.token))
        .expect(404);
      expect(await feedIds(onServer, adult.token)).toEqual([adultRole]);

      // Apply: 409 ROLE_NOT_OPEN, the generic message.
      const refused = await apply(onServer, second.token, kidRole).expect(409);
      expect(refused.body).toMatchObject({
        code: "ROLE_NOT_OPEN",
        title: "This role is not currently accepting applications",
      });

      // Invite: refused as for a closed role.
      const invite = await http(onServer)
        .post("/v1/invitations")
        .set(auth(producer.token))
        .send({ talentId: second.childId, roleId: kidRole })
        .expect(403);
      expect(invite.body).toMatchObject({
        code: "INVITATION_NOT_ALLOWED",
        params: { reason: "ROLE_NOT_OPEN" },
      });

      // The producer side still reads its applicants.
      const list = await http(onServer)
        .get(`/v1/projects/${projectId}/applications`)
        .set(auth(producer.token))
        .expect(200);
      expect(
        (list.body.items as Array<{ id: string }>).map((i) => i.id),
      ).toEqual([applicationId]);
      await http(onServer)
        .get(`/v1/applications/${applicationId}`)
        .set(auth(producer.token))
        .expect(200);

      // Offer: 403 PRODUCER_NOT_VERIFIED, nothing written.
      await prisma.application.update({
        where: { id: applicationId },
        data: { status: "SHORTLISTED" },
      });
      const offer = await http(onServer)
        .post(`/v1/applications/${applicationId}/book`)
        .set(auth(producer.token))
        .send({})
        .expect(403);
      expect(offer.body).toMatchObject({
        code: "PRODUCER_NOT_VERIFIED",
        title: "Verify your account to cast guardian-managed minors",
      });
      // A team member is told it is the owner's badge (UX phase B6).
      const editor = await makeProducer(RENEWED());
      await prisma.projectMember.create({
        data: { projectId, userId: editor.userId, permission: "EDITOR" },
      });
      const memberOffer = await http(onServer)
        .post(`/v1/applications/${applicationId}/book`)
        .set(auth(editor.token))
        .send({})
        .expect(403);
      expect(memberOffer.body.title).toBe(
        "The project owner's account must be verified to cast guardian-managed minors",
      );
      expect(await prisma.booking.count()).toBe(0);

      // Renewed: open again, and the offer goes out.
      await setBadge(producer.producerId, RENEWED());
      expect(await feedIds(onServer, second.token)).toEqual([kidRole]);
      await http(onServer)
        .post(`/v1/applications/${applicationId}/book`)
        .set(auth(producer.token))
        .send({})
        .expect(201);
    });

    it("a badge taken away (verified false) closes the KID role the same way", async () => {
      const producer = await makeProducer();
      const { roleIds } = await makeProject(producer.producerId, "PUBLISHED", [
        { ageGroup: "KID", ageMin: 8, ageMax: 12 },
      ]);
      const guardian = await seedGuardian("APPROVED");
      expect(await feedIds(onServer, guardian.token)).toEqual(roleIds);
      await setBadge(producer.producerId, { verified: false });
      expect(await feedIds(onServer, guardian.token)).toEqual([]);
      const res = await apply(onServer, guardian.token, roleIds[0]).expect(409);
      expect(res.body.code).toBe("ROLE_NOT_OPEN");
    });

    it("reopen-applications: 403 PRODUCER_NOT_VERIFIED with a KID role while the owner is lapsed; reopens once renewed", async () => {
      const producer = await makeProducer(LAPSED());
      const { projectId, roleIds } = await makeProject(
        producer.producerId,
        "PUBLISHED",
        [
          { ageGroup: "KID", ageMin: 8, ageMax: 12 },
          { ageMin: 25, ageMax: 40 },
        ],
      );
      const closedAt = new Date(Date.now() - DAY);
      await prisma.role.updateMany({
        where: { id: { in: roleIds } },
        data: { closedAt, autoClosedAt: closedAt },
      });
      const reopen = (server: Server) =>
        http(server)
          .post(`/v1/projects/${projectId}/reopen-applications`)
          .set(auth(producer.token))
          .send({
            applyDeadline: new Date(Date.now() + 7 * DAY).toISOString(),
          });

      const refused = await reopen(onServer).expect(403);
      expect(refused.body.code).toBe("PRODUCER_NOT_VERIFIED");
      expect(
        await prisma.role.count({
          where: { id: { in: roleIds }, closedAt: null },
        }),
      ).toBe(0);

      await setBadge(producer.producerId, RENEWED());
      await reopen(onServer).expect(200);
      expect(
        await prisma.role.count({
          where: { id: { in: roleIds }, closedAt: null },
        }),
      ).toBe(2);
    });

    it("switch off: reopen-applications reads no badge, as before", async () => {
      const producer = await makeProducer({ verified: false });
      const { projectId, roleIds } = await makeProject(
        producer.producerId,
        "PUBLISHED",
        [{ ageGroup: "KID", ageMin: 8, ageMax: 12 }],
      );
      const closedAt = new Date(Date.now() - DAY);
      await prisma.role.updateMany({
        where: { id: { in: roleIds } },
        data: { closedAt, autoClosedAt: closedAt },
      });
      await http(offServer)
        .post(`/v1/projects/${projectId}/reopen-applications`)
        .set(auth(producer.token))
        .send({ applyDeadline: new Date(Date.now() + 7 * DAY).toISOString() })
        .expect(200);
    });

    // Nit (c): a PATCH's ROLE_AGE_BELOW_ADULT carries the create's
    // params.issues; switch off, PATCH answers exactly as before.
    it("ROLE_AGE_BELOW_ADULT: PATCH answers with the create's params", async () => {
      const producer = await makeProducer();
      const { projectId, roleIds } = await makeProject(
        producer.producerId,
        "DRAFT",
      );
      const created = await addRole(onServer, producer.token, projectId, {
        ageMin: 12,
        ageMax: 30,
      }).expect(400);
      const patched = await http(onServer)
        .patch(`/v1/roles/${roleIds[0]}`)
        .set(auth(producer.token))
        .send({ ageMin: 12 })
        .expect(400);
      expect(patched.body.code).toBe("ROLE_AGE_BELOW_ADULT");
      expect(patched.body.params).toEqual(created.body.params);
      expect(patched.body.params).toMatchObject({
        field: "ageMin",
        issues: [{ path: ["ageMin"] }],
      });
      // Switch off: the schema answers PATCH, as before.
      const offPatch = await http(offServer)
        .patch(`/v1/roles/${roleIds[0]}`)
        .set(auth(producer.token))
        .send({ ageMin: 12 })
        .expect(400);
      expect(offPatch.body.params).toEqual(created.body.params);
    });

    it("the saved-role deadline reminder skips a KID role whose owner lapsed", async () => {
      const producer = await makeProducer(RENEWED());
      const { projectId, roleIds } = await makeProject(
        producer.producerId,
        "PUBLISHED",
        [
          { ageGroup: "KID", ageMin: 8, ageMax: 12 },
          { ageMin: 25, ageMax: 40 },
        ],
      );
      // The deadline is today (Cairo): inside the 24-hour window.
      await prisma.project.update({
        where: { id: projectId },
        data: { applyDeadline: new Date() },
      });
      const [kidRole, adultRole] = roleIds;
      const guardian = await seedGuardian("APPROVED");
      const adult = await makeTalent();
      await prisma.savedRole.createMany({
        data: [
          { talentId: guardian.childId, roleId: kidRole },
          { talentId: adult.talentId, roleId: adultRole },
        ],
      });
      const sweep = () =>
        on.app.get(DiscoveryService).sweepSavedRoleDeadlines(new Date(), 100);
      const reminded = async () =>
        (
          await prisma.savedRole.findMany({
            where: { deadlineNotifiedAt: { not: null } },
          })
        ).map((r) => r.roleId);

      await setBadge(producer.producerId, LAPSED());
      expect(await sweep()).toBe(1);
      expect(await reminded()).toEqual([adultRole]);

      await setBadge(producer.producerId, RENEWED());
      expect(await sweep()).toBe(1);
      expect((await reminded()).sort()).toEqual([kidRole, adultRole].sort());
    });

    // Nit (b): an admin's GET /v1/talents/:id of a guardian-managed profile
    // is 404, as anonymous; the admin's view of a child is the
    // verification queue.
    it("the admin read of a guardian-managed child is 404", async () => {
      const admin = await makeUser("ADMIN");
      const guardian = await seedGuardian("APPROVED");
      for (const path of [
        `/v1/talents/${guardian.childId}`,
        `/v1/public/talents/${guardian.childId}`,
      ]) {
        await http(onServer).get(path).set(auth(admin.token)).expect(404);
      }
    });

    // Finding 2: a KID row whose ages break the KID rule (no ages, an adult
    // or a mixed range) is a legacy KID role: switch on, adults get the
    // switch-off answer on it and children never reach it.
    it("legacy KID roles: adults get the switch-off answers; children never see them", async () => {
      const producer = await makeProducer({ verified: false });
      const { roleIds } = await makeProject(producer.producerId, "PUBLISHED", [
        { ageGroup: "KID" },
        { ageGroup: "KID", ageMin: 20, ageMax: 30 },
        { ageGroup: "KID", ageMin: 10, ageMax: 25 },
      ]);
      const [noAges, adultRange, mixed] = roleIds;
      const adultOn = await makeTalent();
      const adultOff = await makeTalent();
      const guardian = await seedGuardian("APPROVED");

      // Feed: the adult's is the switch-off feed; the child's is empty.
      const offFeed = (await feedIds(offServer, adultOff.token)).sort();
      expect((await feedIds(onServer, adultOn.token)).sort()).toEqual(offFeed);
      expect(offFeed).toEqual([...roleIds].sort());
      expect(await feedIds(onServer, guardian.token)).toEqual([]);

      // Role detail and apply: the same status codes either way.
      for (const roleId of roleIds) {
        const on = await http(onServer)
          .get(`/v1/discover/roles/${roleId}`)
          .set(auth(adultOn.token));
        const offRes = await http(offServer)
          .get(`/v1/discover/roles/${roleId}`)
          .set(auth(adultOff.token));
        expect(on.status).toBe(offRes.status);
        await http(onServer)
          .get(`/v1/discover/roles/${roleId}`)
          .set(auth(guardian.token))
          .expect(404);
      }
      for (const [roleId, status] of [
        [noAges, 201],
        [adultRange, 201],
        [mixed, 409],
      ] as const) {
        const onRes = await apply(onServer, adultOn.token, roleId);
        const offRes = await apply(offServer, adultOff.token, roleId);
        expect([onRes.status, offRes.status]).toEqual([status, status]);
        expect(onRes.body.code).toBe(offRes.body.code);
      }

      // A child is refused as from a role for adults.
      const child = await apply(onServer, guardian.token, adultRange).expect(
        403,
      );
      expect(child.body).toMatchObject({
        code: "APPLICATION_NOT_ALLOWED",
        params: { reason: "ROLE_FOR_ADULTS" },
      });
    });
  });

  // ===========================================================================
  // Switch on: B7 review — a legacy minor's own KID_TALENT account
  // ===========================================================================

  describe("switch on: a legacy minor's own KID_TALENT account (B7 review)", () => {
    it("is not a guardian account: no flag, TALENT is its type, no guardian setup", async () => {
      // As the onset backfill left it: a TALENT account typed KID_TALENT,
      // holding its own minor profile (guardianSetupAt NULL).
      const legacy = await makeTalent({
        isMinor: true,
        dob: new Date(bornYearsAgo(16)),
        guardianConsentStatus: "APPROVED",
      });
      await prisma.user.update({
        where: { id: legacy.userId },
        data: { accountType: "KID_TALENT" },
      });

      for (const server of [onServer, offServer]) {
        const me = await http(server)
          .get("/v1/me")
          .set(auth(legacy.token))
          .expect(200);
        expect(me.body).not.toHaveProperty("guardian");
        const typed = await http(server)
          .post("/v1/auth/account-type")
          .set(auth(legacy.token))
          .send({ type: "TALENT" })
          .expect(200);
        expect(typed.body.user).not.toHaveProperty("guardian");
      }
      const asGuardian = await http(onServer)
        .post("/v1/auth/account-type")
        .set(auth(legacy.token))
        .send({ type: "GUARDIAN" })
        .expect(409);
      expect(asGuardian.body).toMatchObject({
        code: "ACCOUNT_TYPE_ALREADY_SET",
        params: { type: "TALENT" },
      });
      const setup = await http(onServer)
        .post("/v1/talents/me/guardian-setup")
        .set(auth(legacy.token))
        .send(CHILD)
        .expect(403);
      expect(setup.body.code).toBe("GUARDIAN_ACCOUNT_REQUIRED");
      expect(
        await prisma.talentProfile.count({ where: { userId: legacy.userId } }),
      ).toBe(1);
    });

    it("a guardian account is still one, before and after setup", async () => {
      const before = await makeUser("TALENT", { accountType: "KID_TALENT" });
      const me = await http(onServer)
        .get("/v1/me")
        .set(auth(before.token))
        .expect(200);
      expect(me.body.guardian).toBe(true);
      const after = await seedGuardian("PENDING");
      const meAfter = await http(onServer)
        .get("/v1/me")
        .set(auth(after.token))
        .expect(200);
      expect(meAfter.body.guardian).toBe(true);
    });
  });

  // ===========================================================================
  // On → off with data in place
  // ===========================================================================

  describe("switch on → off", () => {
    it("existing rows stay; the child drops out; nothing new is allowed", async () => {
      const guardian = await seedGuardian("APPROVED");
      const producer = await makeProducer();
      const { projectId, roleIds } = await makeProject(
        producer.producerId,
        "PUBLISHED",
        [
          { ageGroup: "KID", ageMin: 8, ageMax: 12 },
          { ageGroup: "KID", ageMin: 6, ageMax: 9 },
        ],
      );
      const [bookedRole, otherKidRole] = roleIds;
      const app = await apply(onServer, guardian.token, bookedRole).expect(201);
      await http(onServer)
        .post(`/v1/applications/${app.body.id}/shortlist`)
        .set(auth(producer.token))
        .send({})
        .expect(200);
      const offer = await http(onServer)
        .post(`/v1/applications/${app.body.id}/book`)
        .set(auth(producer.token))
        .send({})
        .expect(201);
      expect(await searchIds(onServer, producer.token)).toContain(
        guardian.childId,
      );

      jest.spyOn(GuardianMinors.prototype, "isOn").mockReturnValue(false);

      // The rows are as they were.
      expect(
        await prisma.talentProfile.findUniqueOrThrow({
          where: { id: guardian.childId },
        }),
      ).toMatchObject({ guardianConsentStatus: "APPROVED", isMinor: true });
      expect(
        (
          await prisma.booking.findUniqueOrThrow({
            where: { id: offer.body.id },
          })
        ).status,
      ).toBe("ISSUED");

      // The switch reads off everywhere.
      const features = await http(onServer)
        .get("/v1/public/features")
        .expect(200);
      expect(features.body).toEqual({ guardianMinors: false });

      // The child drops out of search and profile reads.
      expect(await searchIds(onServer, producer.token)).not.toContain(
        guardian.childId,
      );
      await http(onServer)
        .get(`/v1/talents/${guardian.childId}`)
        .set(auth(producer.token))
        .expect(404);

      // Nothing new: no apply (a KID role reads closed, as a legacy one
      // does), no KID role, no setup.
      const again = await apply(onServer, guardian.token, otherKidRole);
      expect(again.status).toBe(409);
      expect(again.body.code).toBe("ROLE_NOT_OPEN");
      const kid = await addRole(onServer, producer.token, projectId, {
        ageGroup: "KID",
        ageMin: 8,
        ageMax: 12,
      });
      expect(kid.status).toBe(400);
      await http(onServer)
        .post("/v1/talents/me/guardian-setup")
        .set(auth(guardian.token))
        .send(CHILD)
        .expect(403);
      // The feed is today's: a KID role is listed like a legacy minor role
      // (closed to applications above) until close-minor-roles closes it.
      expect(await feedIds(onServer, guardian.token)).toContain(otherKidRole);

      // The guardian still reads the child's profile, without the flag on
      // the session.
      const own = await http(onServer)
        .get("/v1/talents/me")
        .set(auth(guardian.token))
        .expect(200);
      expect(own.body.id).toBe(guardian.childId);
      const me = await http(onServer)
        .get("/v1/me")
        .set(auth(guardian.token))
        .expect(200);
      expect(me.body).not.toHaveProperty("guardian");

      // What was already agreed goes on: the producer still lists the
      // application, and the guardian may accept the offer already made.
      const list = await http(onServer)
        .get(`/v1/projects/${projectId}/applications`)
        .set(auth(producer.token))
        .expect(200);
      expect(list.body.items.map((i: { id: string }) => i.id)).toEqual([
        app.body.id,
      ]);
      await http(onServer)
        .post(`/v1/bookings/${offer.body.id}/accept`)
        .set(auth(guardian.token))
        .send({})
        .expect(200);
    });
  });
});
