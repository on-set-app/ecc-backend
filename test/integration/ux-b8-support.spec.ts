// =============================================================================
// UX phase B8 — support requests, end to end against a real Postgres.
//   POST /v1/support                                 { subject, message }
//   GET  /v1/admin/support-requests[?status&cursor&limit]
//   GET  /v1/admin/support-requests/:id
//   POST /v1/admin/support-requests/:id/resolve      { note? }
// Auth and roles, bounds, contact-detail redaction and the flag, the stored
// per-account limits (429 with Retry-After), the admin inbox with paging,
// an idempotent resolve that writes one AuditLog row, and the Control Room's
// open count.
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

const HOUR = 3_600_000;
const SUBJECT = "Cannot upload my reel";
const MESSAGE = "The upload stops at 90% every time I try it.";

describe("integration — support requests (UX B8)", () => {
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
        // Cascades to SupportRequest and AuditLog (both reference User).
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
        phone: `+2017${String(seq).padStart(8, "0")}`,
        role,
        roleConfirmedAt: new Date(),
        locale: "en",
        ...data,
      },
    });
    const pair = await tokens.issuePair({ userId: user.id, role });
    return { userId: user.id, token: pair.accessToken };
  }

  async function makeTalent(displayName = "Sara Adel"): Promise<Party> {
    const party = await makeUser("TALENT", {
      email: `t${seq + 1}@example.com`,
    });
    await prisma.talentProfile.create({
      data: {
        userId: party.userId,
        displayName,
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
    return party;
  }

  const submit = (party: Party, body: Record<string, unknown>) =>
    request(server).post("/v1/support").set(auth(party.token)).send(body);

  const admin = (path: string, token: string) =>
    request(server).get(`/v1/admin/support-requests${path}`).set(auth(token));

  const resolve = (id: string, token: string, body: object = {}) =>
    request(server)
      .post(`/v1/admin/support-requests/${id}/resolve`)
      .set(auth(token))
      .send(body);

  // ---------------------------------------------------------------------------
  // POST /v1/support
  // ---------------------------------------------------------------------------

  describe("POST /v1/support", () => {
    it("401s without a token, 403s an admin", async () => {
      await request(server)
        .post("/v1/support")
        .send({ subject: SUBJECT, message: MESSAGE })
        .expect(401);
      const a = await makeUser("ADMIN");
      await submit(a, { subject: SUBJECT, message: MESSAGE }).expect(403);
    });

    it("stores a talent's or a producer's request and answers 201 with it", async () => {
      for (const party of [await makeTalent(), await makeUser("PRODUCER")]) {
        const res = await submit(party, {
          subject: `  ${SUBJECT}  `,
          message: `${MESSAGE}\nThanks.`,
        });
        expect(res.status).toBe(201);
        expect(res.body).toEqual({
          id: expect.any(String),
          subject: SUBJECT,
          message: `${MESSAGE}\nThanks.`,
          status: "OPEN",
          createdAt: expect.any(String),
        });
        const row = await prisma.supportRequest.findUniqueOrThrow({
          where: { id: res.body.id },
        });
        expect(row).toMatchObject({
          userId: party.userId,
          flagged: false,
          status: "OPEN",
          resolvedAt: null,
        });
      }
    });

    it.each([
      ["a short subject", { subject: "ab", message: MESSAGE }, "subject"],
      [
        "a long subject",
        { subject: "x".repeat(121), message: MESSAGE },
        "subject",
      ],
      [
        "a short message",
        { subject: SUBJECT, message: "too short" },
        "message",
      ],
      [
        "a long message",
        { subject: SUBJECT, message: "x".repeat(2001) },
        "message",
      ],
      [
        "invisible padding",
        { subject: "\u200B\u200B\u202Eab", message: MESSAGE },
        "subject",
      ],
    ])("400s %s", async (_label, body, field) => {
      const party = await makeTalent();
      const res = await submit(party, body);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("VALIDATION_FAILED");
      expect(JSON.stringify(res.body)).toContain(field);
      expect(await prisma.supportRequest.count()).toBe(0);
    });

    it("strips bidi and zero-width characters before storing", async () => {
      const party = await makeTalent();
      const res = await submit(party, {
        subject: "Re\u202Eel\u200B upload",
        message: MESSAGE,
      });
      expect(res.status).toBe(201);
      expect(res.body.subject).toBe("Reel upload");
    });

    it("redacts contact details, flags the row, and answers the stored text", async () => {
      const party = await makeTalent();
      const res = await submit(party, {
        subject: "Call me 01012345678",
        message: "Or email me at sara@example.com about the upload.",
      });
      expect(res.status).toBe(201);
      expect(res.body.subject).not.toContain("01012345678");
      expect(res.body.message).not.toContain("sara@example.com");
      expect(res.body.message).toContain("[hidden]");
      const row = await prisma.supportRequest.findUniqueOrThrow({
        where: { id: res.body.id },
      });
      expect(row.flagged).toBe(true);
      expect(row.subject).toBe(res.body.subject);
      expect(row.message).toBe(res.body.message);
    });

    it("refuses a suspended account (a write)", async () => {
      const party = await makeUser("TALENT", { suspendedAt: new Date() });
      const res = await submit(party, { subject: SUBJECT, message: MESSAGE });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe("ACCOUNT_SUSPENDED");
    });

    it("429s the 4th request in an hour, with the limiter's shape and Retry-After", async () => {
      const party = await makeTalent();
      const other = await makeTalent("Other");
      for (let i = 0; i < 3; i += 1) {
        await submit(party, { subject: SUBJECT, message: MESSAGE }).expect(201);
      }
      const res = await submit(party, { subject: SUBJECT, message: MESSAGE });
      expect(res.status).toBe(429);
      expect(res.body).toMatchObject({
        code: "RATE_LIMITED",
        status: 429,
        title: "Too many requests",
        params: { retryAfterSeconds: expect.any(Number) },
      });
      const wait = res.body.params.retryAfterSeconds as number;
      expect(wait).toBeGreaterThan(3500);
      expect(wait).toBeLessThanOrEqual(3600);
      expect(res.body.detail).toBe(`Please try again in ${wait} seconds.`);
      expect(res.headers["retry-after"]).toBe(String(wait));
      expect(
        await prisma.supportRequest.count({ where: { userId: party.userId } }),
      ).toBe(3);
      // Per account: another account is not affected.
      await submit(other, { subject: SUBJECT, message: MESSAGE }).expect(201);
    });

    it("429s the 11th request in a day even when the hour is clear", async () => {
      const party = await makeTalent();
      const now = Date.now();
      await prisma.supportRequest.createMany({
        data: Array.from({ length: 10 }, (_, i) => ({
          userId: party.userId,
          subject: SUBJECT,
          message: MESSAGE,
          createdAt: new Date(now - (2 + i * 2) * HOUR),
        })),
      });
      const res = await submit(party, { subject: SUBJECT, message: MESSAGE });
      expect(res.status).toBe(429);
      // The oldest of the ten (20 h old) leaves the day in about 4 h.
      expect(res.body.params.retryAfterSeconds).toBeGreaterThan(4 * 3600 - 60);
      expect(res.body.params.retryAfterSeconds).toBeLessThanOrEqual(4 * 3600);
    });

    it("counts parallel requests one after another (no burst past the limit)", async () => {
      const party = await makeTalent();
      const results = await Promise.all(
        Array.from({ length: 6 }, () =>
          submit(party, { subject: SUBJECT, message: MESSAGE }),
        ),
      );
      const statuses = results.map((r) => r.status).sort();
      expect(statuses).toEqual([201, 201, 201, 429, 429, 429]);
      expect(
        await prisma.supportRequest.count({ where: { userId: party.userId } }),
      ).toBe(3);
    });
  });

  // ---------------------------------------------------------------------------
  // Admin
  // ---------------------------------------------------------------------------

  describe("admin routes", () => {
    it("401s without a token and 403s every non-admin", async () => {
      await request(server).get("/v1/admin/support-requests").expect(401);
      const talent = await makeTalent();
      const producer = await makeUser("PRODUCER");
      for (const party of [talent, producer]) {
        await admin("", party.token).expect(403);
        await admin("/anything", party.token).expect(403);
        await resolve("anything", party.token).expect(403);
      }
    });

    it("lists oldest first with the requester, filters by status, pages by cursor", async () => {
      const a = await makeUser("ADMIN");
      const talent = await makeTalent("Sara Adel");
      const producer = await makeUser("PRODUCER", {
        email: "nile@example.com",
      });
      await prisma.producerProfile.create({
        data: {
          userId: producer.userId,
          companyName: "Nile Studio",
          companyType: "PRODUCTION_HOUSE",
          city: "Cairo",
          governorate: "Cairo",
        },
      });
      const first = (
        await submit(talent, { subject: "First", message: MESSAGE }).expect(201)
      ).body.id as string;
      const second = (
        await submit(producer, {
          subject: "Second",
          message: "Call 01012345678 please, it is urgent.",
        }).expect(201)
      ).body.id as string;

      const page1 = await admin("?limit=1", a.token).expect(200);
      expect(page1.body.items).toHaveLength(1);
      expect(page1.body.items[0]).toMatchObject({
        id: first,
        subject: "First",
        flagged: false,
        status: "OPEN",
        resolvedAt: null,
        resolvedBy: null,
        resolutionNote: null,
        requester: {
          userId: talent.userId,
          role: "TALENT",
          name: "Sara Adel",
          email: expect.stringContaining("@example.com"),
        },
      });
      expect(page1.body.nextCursor).toEqual(expect.any(String));

      const page2 = await admin(
        `?limit=1&cursor=${page1.body.nextCursor}`,
        a.token,
      ).expect(200);
      expect(page2.body.items.map((i: { id: string }) => i.id)).toEqual([
        second,
      ]);
      expect(page2.body.items[0]).toMatchObject({
        flagged: true,
        requester: {
          userId: producer.userId,
          role: "PRODUCER",
          name: "Nile Studio",
          email: "nile@example.com",
        },
      });
      expect(page2.body.nextCursor).toBeNull();

      await resolve(first, a.token).expect(200);
      const open = await admin("?status=OPEN", a.token).expect(200);
      expect(open.body.items.map((i: { id: string }) => i.id)).toEqual([
        second,
      ]);
      const resolved = await admin("?status=RESOLVED", a.token).expect(200);
      expect(resolved.body.items.map((i: { id: string }) => i.id)).toEqual([
        first,
      ]);
      await admin("?status=CLOSED", a.token).expect(400);
      await admin("?cursor=not-a-cursor", a.token).expect(400);
    });

    it("reads one request, 404s an unknown one", async () => {
      const a = await makeUser("ADMIN");
      const talent = await makeTalent();
      const id = (
        await submit(talent, { subject: SUBJECT, message: MESSAGE }).expect(201)
      ).body.id as string;
      const res = await admin(`/${id}`, a.token).expect(200);
      expect(res.body).toMatchObject({
        id,
        subject: SUBJECT,
        message: MESSAGE,
        requester: { userId: talent.userId, role: "TALENT" },
      });
      const missing = await admin("/no-such-request", a.token);
      expect(missing.status).toBe(404);
      expect(missing.body.code).toBe("NOT_FOUND");
    });

    it("resolves once: the first note stays and one AuditLog row is written", async () => {
      const a = await makeUser("ADMIN", { email: "ops@example.com" });
      const b = await makeUser("ADMIN");
      const talent = await makeTalent();
      const id = (
        await submit(talent, { subject: SUBJECT, message: MESSAGE }).expect(201)
      ).body.id as string;

      const first = await resolve(id, a.token, { note: " Sent a fix " });
      expect(first.status).toBe(200);
      expect(first.body).toMatchObject({
        id,
        status: "RESOLVED",
        resolutionNote: "Sent a fix",
        resolvedBy: { userId: a.userId, email: "ops@example.com" },
        resolvedAt: expect.any(String),
      });

      const again = await resolve(id, b.token, { note: "Different" });
      expect(again.status).toBe(200);
      expect(again.body).toMatchObject({
        status: "RESOLVED",
        resolutionNote: "Sent a fix",
        resolvedBy: { userId: a.userId },
        resolvedAt: first.body.resolvedAt,
      });

      const audits = await prisma.auditLog.findMany({
        where: { action: "admin.support_request_resolve" },
      });
      expect(audits).toHaveLength(1);
      expect(audits[0]).toMatchObject({
        actorId: a.userId,
        subjectType: "support_request",
        subjectId: id,
        params: { note: "Sent a fix" },
      });
    });

    it("resolves without a note; 404s an unknown id; 400s a long note", async () => {
      const a = await makeUser("ADMIN");
      const talent = await makeTalent();
      const id = (
        await submit(talent, { subject: SUBJECT, message: MESSAGE }).expect(201)
      ).body.id as string;
      await resolve(id, a.token, { note: "x".repeat(501) }).expect(400);
      const res = await resolve(id, a.token).expect(200);
      expect(res.body.resolutionNote).toBeNull();
      await resolve("no-such-request", a.token).expect(404);
    });

    it("parallel resolves write one AuditLog row", async () => {
      const a = await makeUser("ADMIN");
      const talent = await makeTalent();
      const id = (
        await submit(talent, { subject: SUBJECT, message: MESSAGE }).expect(201)
      ).body.id as string;
      const results = await Promise.all(
        Array.from({ length: 4 }, (_, i) =>
          resolve(id, a.token, { note: `note ${i}` }),
        ),
      );
      expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
      expect(
        await prisma.auditLog.count({
          where: { action: "admin.support_request_resolve", subjectId: id },
        }),
      ).toBe(1);
    });

    it("a deleted requester takes their requests along (cascade)", async () => {
      const talent = await makeTalent();
      await submit(talent, { subject: SUBJECT, message: MESSAGE }).expect(201);
      await prisma.user.delete({ where: { id: talent.userId } });
      expect(await prisma.supportRequest.count()).toBe(0);
    });

    it("the Control Room's queues answer carries the open count", async () => {
      const a = await makeUser("ADMIN");
      const talent = await makeTalent();
      const ids: string[] = [];
      for (let i = 0; i < 2; i += 1) {
        ids.push(
          (
            await submit(talent, { subject: SUBJECT, message: MESSAGE }).expect(
              201,
            )
          ).body.id as string,
        );
      }
      const before = await request(server)
        .get("/v1/admin/metrics/queues")
        .set(auth(a.token))
        .expect(200);
      expect(before.body.openSupportRequests).toBe(2);
      // Resolving clears the cached answer.
      await resolve(ids[0], a.token).expect(200);
      const after = await request(server)
        .get("/v1/admin/metrics/queues")
        .set(auth(a.token))
        .expect(200);
      expect(after.body.openSupportRequests).toBe(1);
    });
  });
});
