// =============================================================================
// UX phase B8 — "Report a concern": a report about no particular subject.
//   POST /v1/reports  { subjectType: "GENERAL", reason, notes, consents }
// Filed with the good-faith tick stored against it (B5's write, same
// transaction), subjectId NULL, 5 per account per day; refused without the
// tick, with a subjectId, with another reason or without notes. Old builds'
// targeted reports are unchanged. The admin queue shows it with subject null
// and refuses hide and warn on it. The migration's CHECK keeps subjectId NULL
// exactly for GENERAL.
// =============================================================================
import request from "supertest";
import type { Server } from "node:http";

import type { Prisma } from "@prisma/client";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

interface Party {
  userId: string;
  token: string;
}

const V = "2026-12-21";
const HOUR = 3_600_000;
const TICK = [{ kind: "REPORT_GOOD_FAITH", version: V }];
const NOTES = "A casting call asked me to pay for an audition slot.";

describe("integration — GENERAL reports (UX B8)", () => {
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
    await ctx.app.get(RedisService).getClient().flushdb();
    for (let attempt = 1; ; attempt += 1) {
      try {
        // Cascades to Report, UserConsent, Notification and AuditLog.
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

  async function makeUser(
    role: "TALENT" | "PRODUCER" | "ADMIN",
    data: Partial<Prisma.UserUncheckedCreateInput> = {},
  ): Promise<Party> {
    seq += 1;
    const user = await prisma.user.create({
      data: {
        phone: `+2018${String(seq).padStart(8, "0")}`,
        role,
        roleConfirmedAt: new Date(),
        locale: "en",
        ...data,
      },
    });
    const pair = await tokens.issuePair({ userId: user.id, role });
    return { userId: user.id, token: pair.accessToken };
  }

  async function makeTalent(): Promise<Party & { talentId: string }> {
    const party = await makeUser("TALENT");
    const talent = await prisma.talentProfile.create({
      data: {
        userId: party.userId,
        displayName: `Talent ${seq}`,
        dob: new Date("1995-06-15T00:00:00.000Z"),
        gender: "FEMALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR"],
        languages: [],
        skills: [],
        dialects: [],
      },
    });
    return { ...party, talentId: talent.id };
  }

  const report = (party: Party, body: Record<string, unknown>) =>
    request(server).post("/v1/reports").set(auth(party.token)).send(body);

  const general = (over: Record<string, unknown> = {}) => ({
    subjectType: "GENERAL",
    reason: "SUSPICIOUS_CASTING",
    notes: NOTES,
    consents: TICK,
    ...over,
  });

  async function sqlState(sql: string, ...values: unknown[]) {
    try {
      await prisma.$executeRawUnsafe(sql, ...values);
      return null;
    } catch (err) {
      const meta = (err as { meta?: { code?: string } }).meta;
      return meta?.code ?? String(err);
    }
  }

  // ---------------------------------------------------------------------------
  // Filing
  // ---------------------------------------------------------------------------

  it("files a GENERAL report with subjectId null and the tick stored against it", async () => {
    const talent = await makeTalent();
    const res = await report(talent, general());
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      subjectType: "GENERAL",
      subjectId: null,
      reason: "SUSPICIOUS_CASTING",
      notes: NOTES,
      flagged: false,
      status: "OPEN",
      // SUSPICIOUS_CASTING files at least HIGH.
      priority: "HIGH",
    });
    const row = await prisma.report.findUniqueOrThrow({
      where: { id: res.body.id },
    });
    expect(row).toMatchObject({
      reporterId: talent.userId,
      subjectType: "GENERAL",
      subjectId: null,
      source: "DIRECT",
    });
    const consents = await prisma.userConsent.findMany({
      where: { userId: talent.userId },
    });
    expect(consents).toHaveLength(1);
    expect(consents[0]).toMatchObject({
      doc: "REPORT_GOOD_FAITH",
      version: V,
      contextType: "REPORT",
      contextId: res.body.id,
    });
  });

  it("takes each of the five reasons; a producer can file one too", async () => {
    const producer = await makeUser("PRODUCER");
    const priorities: Record<string, string> = {};
    for (const reason of [
      "SUSPICIOUS_CASTING",
      "HARASSMENT",
      "FAKE_PROFILE",
      "PRIVACY_CONCERN",
      "OTHER",
    ]) {
      const res = await report(producer, general({ reason }));
      expect(res.status).toBe(201);
      priorities[reason] = res.body.priority;
    }
    expect(priorities).toEqual({
      SUSPICIOUS_CASTING: "HIGH",
      HARASSMENT: "NORMAL",
      FAKE_PROFILE: "NORMAL",
      PRIVACY_CONCERN: "NORMAL",
      OTHER: "NORMAL",
    });
  });

  it("redacts contact details in the notes and flags the report", async () => {
    const talent = await makeTalent();
    const res = await report(
      talent,
      general({ notes: "He wants me to call 01012345678 off the app." }),
    );
    expect(res.status).toBe(201);
    expect(res.body.flagged).toBe(true);
    expect(res.body.notes).not.toContain("01012345678");
  });

  it("strips invisible characters first: a phone split by them is still hidden", async () => {
    const talent = await makeTalent();
    const res = await report(
      talent,
      general({
        notes: "He wants me to call 010\u200B1234\u200B5678 \u202Etoday.",
      }),
    );
    expect(res.status).toBe(201);
    expect(res.body.flagged).toBe(true);
    expect(res.body.notes).not.toMatch(/[\u200B\u202E]/);
    expect(res.body.notes).not.toContain("01012345678");
    // Notes made only of invisible characters are no notes.
    const empty = await report(talent, general({ notes: "\u200B".repeat(12) }));
    expect(empty.status).toBe(400);
  });

  it.each([
    [
      "without the tick",
      { consents: undefined },
      "CONSENT_REQUIRED",
      "consents",
    ],
    [
      "with an empty tick list",
      { consents: [] },
      "CONSENT_REQUIRED",
      "consents",
    ],
    [
      "with the tick at an unknown version",
      { consents: [{ kind: "REPORT_GOOD_FAITH", version: "1999-01-01" }] },
      "CONSENT_VERSION_UNKNOWN",
      "consents",
    ],
    ["with a subjectId", { subjectId: "p1" }, "VALIDATION_FAILED", "subjectId"],
    [
      "with subjectId null",
      { subjectId: null },
      "VALIDATION_FAILED",
      "subjectId",
    ],
    ["with another reason", { reason: "SPAM" }, "VALIDATION_FAILED", "reason"],
    [
      "with MINOR_SAFETY",
      { reason: "MINOR_SAFETY" },
      "VALIDATION_FAILED",
      "reason",
    ],
    ["without notes", { notes: undefined }, "VALIDATION_FAILED", "notes"],
    [
      "with short notes",
      { notes: "  too short " },
      "VALIDATION_FAILED",
      "notes",
    ],
    [
      "with long notes",
      { notes: "x".repeat(1001) },
      "VALIDATION_FAILED",
      "notes",
    ],
  ])("400s %s and stores nothing", async (_label, over, code, field) => {
    const talent = await makeTalent();
    const res = await report(talent, general(over));
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(code);
    expect(JSON.stringify(res.body)).toContain(field);
    expect(await prisma.report.count()).toBe(0);
    expect(await prisma.userConsent.count()).toBe(0);
  });

  it("allows 5 a day per account: the 6th is a 429 with Retry-After", async () => {
    const talent = await makeTalent();
    const other = await makeTalent();
    for (let i = 0; i < 5; i += 1) {
      await report(talent, general()).expect(201);
    }
    const res = await report(talent, general());
    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({
      code: "RATE_LIMITED",
      title: "Too many requests",
      params: { retryAfterSeconds: expect.any(Number) },
    });
    expect(res.body.params.retryAfterSeconds).toBeGreaterThan(24 * 3600 - 60);
    expect(res.headers["retry-after"]).toBe(
      String(res.body.params.retryAfterSeconds),
    );
    expect(
      await prisma.report.count({ where: { reporterId: talent.userId } }),
    ).toBe(5);
    // The refused report stored no tick either.
    expect(
      await prisma.userConsent.count({ where: { userId: talent.userId } }),
    ).toBe(5);
    // Per account; and targeted reports are not counted or limited by it.
    await report(other, general()).expect(201);
    await report(talent, {
      subjectType: "TALENT_PROFILE",
      subjectId: other.talentId,
      reason: "SPAM",
    }).expect(201);
  });

  it("counts a sliding 24 hours", async () => {
    const talent = await makeTalent();
    for (const hoursAgo of [25, 23, 22, 21, 20]) {
      await prisma.report.create({
        data: {
          reporterId: talent.userId,
          subjectType: "GENERAL",
          subjectId: null,
          reason: "OTHER",
          notes: NOTES,
          createdAt: new Date(Date.now() - hoursAgo * HOUR),
        },
      });
    }
    // Four inside the day: one more fits, then the 23-hour-old one frees a
    // slot in about an hour.
    await report(talent, general()).expect(201);
    const res = await report(talent, general());
    expect(res.status).toBe(429);
    expect(res.body.params.retryAfterSeconds).toBeLessThanOrEqual(3600);
    expect(res.body.params.retryAfterSeconds).toBeGreaterThan(3500);
  });

  it("parallel GENERAL reports cannot burst past the limit", async () => {
    const talent = await makeTalent();
    const results = await Promise.all(
      Array.from({ length: 8 }, () => report(talent, general())),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(5);
    expect(results.filter((r) => r.status === 429)).toHaveLength(3);
  });

  it("an old build's targeted report is unchanged (no tick, same answer)", async () => {
    const talent = await makeTalent();
    const target = await makeTalent();
    const res = await report(talent, {
      subjectType: "TALENT_PROFILE",
      subjectId: target.talentId,
      reason: "FAKE_PROFILE",
      notes: "Uses someone else's photos.",
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      subjectType: "TALENT_PROFILE",
      subjectId: target.talentId,
      reason: "FAKE_PROFILE",
      status: "OPEN",
      priority: "NORMAL",
    });
    expect(await prisma.userConsent.count()).toBe(0);
    // A targeted report still needs its subjectId.
    const missing = await report(talent, {
      subjectType: "TALENT_PROFILE",
      reason: "SPAM",
    });
    expect(missing.status).toBe(400);
    // The two new reasons are GENERAL's only: an installed build never reads
    // one back on a targeted report.
    for (const reason of ["SUSPICIOUS_CASTING", "PRIVACY_CONCERN"]) {
      const res2 = await report(talent, {
        subjectType: "PROJECT",
        subjectId: "any-project",
        reason,
      });
      expect(res2.status).toBe(400);
      expect(res2.body.code).toBe("VALIDATION_FAILED");
    }
  });

  it("strips invisible characters from targeted notes before the contact filter", async () => {
    const talent = await makeTalent();
    const target = await makeTalent();
    const res = await report(talent, {
      subjectType: "TALENT_PROFILE",
      subjectId: target.talentId,
      reason: "OFF_PLATFORM_CONTACT",
      notes: "call 010\u200B1234\u200B5678 \u202Enow",
    });
    expect(res.status).toBe(201);
    expect(res.body.flagged).toBe(true);
    expect(res.body.notes).not.toMatch(/[\u200B\u202E]/);
    expect(res.body.notes).not.toContain("01012345678");
  });

  // ---------------------------------------------------------------------------
  // Admin
  // ---------------------------------------------------------------------------

  describe("admin queue", () => {
    it("lists and reads it with subject null, beside targeted reports", async () => {
      const a = await makeUser("ADMIN");
      const talent = await makeTalent();
      const target = await makeTalent();
      const id = (await report(talent, general()).expect(201)).body.id;
      const targetedId = (
        await report(talent, {
          subjectType: "TALENT_PROFILE",
          subjectId: target.talentId,
          reason: "MINOR_SAFETY",
        }).expect(201)
      ).body.id;

      const list = await request(server)
        .get("/v1/admin/reports")
        .set(auth(a.token))
        .expect(200);
      const find = (wanted: string) =>
        list.body.items.find((i: { id: string }) => i.id === wanted);
      expect(find(id)).toMatchObject({
        subjectType: "GENERAL",
        subjectId: null,
        subject: null,
        reason: "SUSPICIOUS_CASTING",
        priority: "HIGH",
      });
      expect(find(targetedId)).toMatchObject({
        subjectType: "TALENT_PROFILE",
        subjectId: target.talentId,
        subject: { exists: true, ownerUserId: target.userId },
        priority: "URGENT",
      });

      const one = await request(server)
        .get(`/v1/admin/reports/${id}`)
        .set(auth(a.token))
        .expect(200);
      expect(one.body).toMatchObject({ subjectId: null, subject: null });
    });

    it.each(["RESOLVE_HIDE_SUBJECT", "RESOLVE_WARN"])(
      "refuses %s with a 400 and leaves the report open",
      async (action) => {
        const a = await makeUser("ADMIN");
        const talent = await makeTalent();
        const id = (await report(talent, general()).expect(201)).body.id;
        const res = await request(server)
          .post(`/v1/admin/reports/${id}/resolve`)
          .set(auth(a.token))
          .send({ action, reason: "Breaks the community rules" });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe("VALIDATION_FAILED");
        expect(res.body.params).toMatchObject({
          field: "action",
          subjectType: "GENERAL",
        });
        const row = await prisma.report.findUniqueOrThrow({ where: { id } });
        expect(row.status).toBe("OPEN");
        expect(await prisma.auditLog.count({ where: { subjectId: id } })).toBe(
          0,
        );
      },
    );

    it("dismisses it and tells the reporter", async () => {
      const a = await makeUser("ADMIN");
      const talent = await makeTalent();
      const id = (await report(talent, general()).expect(201)).body.id;
      const res = await request(server)
        .post(`/v1/admin/reports/${id}/resolve`)
        .set(auth(a.token))
        .send({ action: "DISMISS", resolutionNote: "Looked into it." });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        status: "DISMISSED",
        subjectId: null,
      });
      expect(
        await prisma.notification.count({
          where: { userId: talent.userId, type: "REPORT_RESOLVED" },
        }),
      ).toBe(1);
    });
  });

  // ---------------------------------------------------------------------------
  // Migration
  // ---------------------------------------------------------------------------

  describe("migration", () => {
    it("the CHECK is validated and keeps subjectId NULL exactly for GENERAL", async () => {
      const [constraint] = await prisma.$queryRawUnsafe<
        { convalidated: boolean }[]
      >(
        `SELECT convalidated FROM pg_constraint WHERE conname = 'Report_subject_general_check'`,
      );
      expect(constraint).toEqual({ convalidated: true });

      const talent = await makeTalent();
      const insert = (type: string, subjectId: string | null) =>
        sqlState(
          `INSERT INTO "Report" ("id", "reporterId", "subjectType", "subjectId", "reason")
           VALUES (gen_random_uuid()::text, $1, $2::"ReportSubjectType", $3, 'OTHER')`,
          talent.userId,
          type,
          subjectId,
        );
      // 23514 = check_violation
      expect(await insert("GENERAL", "p1")).toBe("23514");
      expect(await insert("PROJECT", null)).toBe("23514");
      expect(await insert("MESSAGE", null)).toBe("23514");
      expect(await insert("GENERAL", null)).toBeNull();
      expect(await insert("PROJECT", "p1")).toBeNull();
    });

    it("leaves the old targeted rows' uniqueness as it was", async () => {
      const talent = await makeTalent();
      const target = await makeTalent();
      const body = {
        subjectType: "TALENT_PROFILE",
        subjectId: target.talentId,
        reason: "SPAM",
      };
      const first = await report(talent, body).expect(201);
      // One open report per reporter and subject: the same one comes back.
      const second = await report(talent, body);
      expect([200, 201]).toContain(second.status);
      expect(second.body.id).toBe(first.body.id);
    });
  });
});
