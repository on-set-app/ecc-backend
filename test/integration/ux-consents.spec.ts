// =============================================================================
// UX phase B5 — stored tick boxes, end to end against a real Postgres.
//   POST /v1/roles/:roleId/applications   consents → APPLICATION context
//   POST /v1/projects/:id/submit          consents → PROJECT context
//   POST /v1/applications/:id/book        consents → BOOKING context
//   POST /v1/reports                      consents → REPORT context
//   GET  /v1/me/consents                  the caller's own rows, newest first
// Each action: with and without ticks (old builds), bad kind / version /
// duplicate, the wrong action's kind, atomicity both ways (a refused action
// stores nothing; a failed tick write undoes the action), and races.
// =============================================================================
import request from "supertest";
import type { Server } from "node:http";

import type { Prisma } from "@prisma/client";

import { NotFoundError } from "../../src/common/errors/app-error";
import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { ProjectRepository } from "../../src/modules/project/project.repository";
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
interface ConsentItem {
  id: string;
  kind: string;
  version: string;
  locale: string;
  acceptedAt: string;
  context: { type: string; id: string } | null;
}

const V = "2026-12-21";
const DAY = 86_400_000;
const tick = (kind: string, version = V) => ({ kind, version });

describe("integration — stored tick boxes (UX B5)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let tokens: TokenService;
  let server: Server;
  let phoneSeq = 0;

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
        await prisma.$executeRawUnsafe('TRUNCATE TABLE "User" CASCADE');
        return;
      } catch (err) {
        const deadlock = String(err).includes("40P01");
        if (!deadlock || attempt >= 5) throw err;
        await new Promise((r) => setTimeout(r, 100 * attempt));
      }
    }
  });

  // ---------------------------------------------------------------------------
  // Seeding
  // ---------------------------------------------------------------------------

  const nextPhone = () => `+2016${String(++phoneSeq).padStart(8, "0")}`;
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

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
    const pair = await tokens.issuePair({ userId: user.id, role });
    return { userId: user.id, token: pair.accessToken };
  }

  async function makeProducer(): Promise<Producer> {
    const user = await makeUser("PRODUCER");
    const profile = await prisma.producerProfile.create({
      data: {
        userId: user.userId,
        companyName: "Nile Studio",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified: true,
      },
    });
    return { ...user, producerId: profile.id };
  }

  async function makeTalent(
    user: Partial<Prisma.UserUncheckedCreateInput> = {},
  ): Promise<Talent> {
    const party = await makeUser("TALENT", { locale: "ar", ...user });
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
      },
    });
    return { ...party, talentId: talent.id };
  }

  async function makeProject(
    producerId: string,
    status: "DRAFT" | "PUBLISHED",
  ): Promise<{ projectId: string; roleId: string }> {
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
          ? { moderatedBy: "admin-user-id", moderatedAt: new Date() }
          : {}),
        roles: {
          create: {
            title: "Lead",
            category: "ACTOR",
            categories: ["ACTOR"],
            headcount: 1,
            gender: "FEMALE",
            ageMin: 25,
            ageMax: 40,
            payStatus: "PAID",
            payAmountEgp: 5000,
            description: "The lead role.",
          },
        },
      },
      include: { roles: true },
    });
    return { projectId: project.id, roleId: project.roles[0].id };
  }

  async function shortlisted(
    producer: Producer,
    talent: Talent,
  ): Promise<string> {
    const { roleId } = await makeProject(producer.producerId, "PUBLISHED");
    const application = await prisma.application.create({
      data: {
        talentId: talent.talentId,
        roleId,
        selectedMediaIds: [],
        status: "SHORTLISTED",
      },
    });
    return application.id;
  }

  const consentRows = (userId: string) =>
    prisma.userConsent.findMany({
      where: { userId },
      orderBy: [{ doc: "asc" }],
    });

  // One request per action, with a body built by the test.
  type Action = "apply" | "submit" | "book" | "report";

  async function setup(action: Action): Promise<{
    caller: Party;
    // `as` sends with another account's token (default: the caller's).
    send: (
      body: Record<string, unknown> | undefined,
      as?: Party,
    ) => request.Test;
    entityCount: () => Promise<number>;
  }> {
    const producer = await makeProducer();
    switch (action) {
      case "apply": {
        const talent = await makeTalent();
        const { roleId } = await makeProject(producer.producerId, "PUBLISHED");
        return {
          caller: talent,
          send: (body, as = talent) =>
            request(server)
              .post(`/v1/roles/${roleId}/applications`)
              .set(auth(as.token))
              .send(body ?? {}),
          entityCount: () => prisma.application.count({ where: { roleId } }),
        };
      }
      case "submit": {
        const { projectId } = await makeProject(producer.producerId, "DRAFT");
        return {
          caller: producer,
          send: (body, as = producer) => {
            const req = request(server)
              .post(`/v1/projects/${projectId}/submit`)
              .set(auth(as.token));
            return body === undefined ? req : req.send(body);
          },
          entityCount: () =>
            prisma.project.count({
              where: { id: projectId, status: "PENDING_REVIEW" },
            }),
        };
      }
      case "book": {
        const talent = await makeTalent();
        const applicationId = await shortlisted(producer, talent);
        return {
          caller: producer,
          send: (body, as = producer) =>
            request(server)
              .post(`/v1/applications/${applicationId}/book`)
              .set(auth(as.token))
              .send(body ?? {}),
          entityCount: () => prisma.booking.count({ where: { applicationId } }),
        };
      }
      case "report": {
        const talent = await makeTalent();
        const { projectId } = await makeProject(
          producer.producerId,
          "PUBLISHED",
        );
        return {
          caller: talent,
          send: (body, as = talent) =>
            request(server)
              .post("/v1/reports")
              .set(auth(as.token))
              .send({
                subjectType: "PROJECT",
                subjectId: projectId,
                reason: "SPAM",
                ...body,
              }),
          entityCount: () =>
            prisma.report.count({ where: { subjectId: projectId } }),
        };
      }
    }
  }

  // Make every UserConsent insert fail while `run` runs (a test trigger).
  async function withConsentWritesRefused(run: () => Promise<void>) {
    await prisma.$executeRawUnsafe(`
      CREATE OR REPLACE FUNCTION ux_b5_refuse_consent() RETURNS trigger
      LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'consent write refused (test)'; END $$`);
    await prisma.$executeRawUnsafe(`
      CREATE TRIGGER ux_b5_refuse_consent BEFORE INSERT ON "UserConsent"
      FOR EACH ROW EXECUTE FUNCTION ux_b5_refuse_consent()`);
    try {
      await run();
    } finally {
      await prisma.$executeRawUnsafe(
        'DROP TRIGGER ux_b5_refuse_consent ON "UserConsent"',
      );
      await prisma.$executeRawUnsafe("DROP FUNCTION ux_b5_refuse_consent()");
    }
  }

  const OWN_TICKS: Record<Action, string[]> = {
    apply: ["APPLY_AVAILABLE_FOR_DATES", "APPLY_SHARE_PROFILE"],
    submit: ["PROJECT_LEGITIMATE_CASTING"],
    book: ["OFFER_NO_PAYMENTS_OR_CONTRACTS"],
    report: ["REPORT_GOOD_FAITH"],
  };
  const CONTEXT: Record<Action, string> = {
    apply: "APPLICATION",
    submit: "PROJECT",
    book: "BOOKING",
    report: "REPORT",
  };
  const ACTIONS: Action[] = ["apply", "submit", "book", "report"];

  // ---------------------------------------------------------------------------
  // Each action stores its ticks with the entity
  // ---------------------------------------------------------------------------

  describe.each(ACTIONS)("%s", (action) => {
    it("stores every tick with the entity as context, in the account language", async () => {
      const { caller, send, entityCount } = await setup(action);
      const res = await send({
        consents: OWN_TICKS[action].map((k) => tick(k)),
      });
      expect(res.status).toBe(201);
      expect(await entityCount()).toBe(1);

      const rows = await consentRows(caller.userId);
      expect(rows.map((r) => r.doc)).toEqual([...OWN_TICKS[action]].sort());
      for (const row of rows) {
        expect(row).toMatchObject({
          version: V,
          locale: action === "apply" || action === "report" ? "ar" : "en",
          contextType: CONTEXT[action],
          contextId: res.body.id,
        });
      }
    });

    it("works as before without consents (old builds) and stores nothing", async () => {
      const { caller, send, entityCount } = await setup(action);
      const res = await send(action === "submit" ? undefined : {});
      expect(res.status).toBe(201);
      expect(res.body).not.toHaveProperty("consents");
      expect(await entityCount()).toBe(1);
      expect(await consentRows(caller.userId)).toHaveLength(0);
    });

    it("accepts an empty list and stores nothing", async () => {
      const { caller, send, entityCount } = await setup(action);
      expect((await send({ consents: [] })).status).toBe(201);
      expect(await entityCount()).toBe(1);
      expect(await consentRows(caller.userId)).toHaveLength(0);
    });

    it.each([
      ["an unknown kind", "NOT_A_TICK"],
      ["a legal document", "TERMS"],
      ["another action's tick", "OTHER"],
    ])(
      "refuses %s with 400 CONSENT_KIND_NOT_ALLOWED and does nothing",
      async (_label, kind) => {
        const { caller, send, entityCount } = await setup(action);
        const wrong =
          kind === "OTHER"
            ? OWN_TICKS[action === "report" ? "apply" : "report"][0]
            : kind;
        const res = await send({
          consents: [tick(OWN_TICKS[action][0]), tick(wrong)],
        });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe("CONSENT_KIND_NOT_ALLOWED");
        expect(res.body.params.field).toBe("consents.1.kind");
        expect(await entityCount()).toBe(0);
        expect(await consentRows(caller.userId)).toHaveLength(0);
      },
    );

    it("refuses an unknown version with 400 CONSENT_VERSION_UNKNOWN and does nothing", async () => {
      const { caller, send, entityCount } = await setup(action);
      const res = await send({
        consents: [tick(OWN_TICKS[action][0], "1999-01-01")],
      });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("CONSENT_VERSION_UNKNOWN");
      expect(res.body.params.field).toBe("consents.0.version");
      expect(await entityCount()).toBe(0);
      expect(await consentRows(caller.userId)).toHaveLength(0);
    });

    it("refuses the same kind twice with 400 VALIDATION_FAILED and does nothing", async () => {
      const { caller, send, entityCount } = await setup(action);
      const kind = OWN_TICKS[action][0];
      const res = await send({ consents: [tick(kind), tick(kind)] });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("VALIDATION_FAILED");
      expect(res.body.params.field).toBe("consents.1.kind");
      expect(await entityCount()).toBe(0);
      expect(await consentRows(caller.userId)).toHaveLength(0);
    });

    it("refuses a malformed list with 400 VALIDATION_FAILED", async () => {
      const { send, entityCount } = await setup(action);
      const res = await send({ consents: { kind: OWN_TICKS[action][0] } });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("VALIDATION_FAILED");
      expect(await entityCount()).toBe(0);
    });

    it("rolls the action back when the tick cannot be stored", async () => {
      const { caller, send, entityCount } = await setup(action);
      await withConsentWritesRefused(async () => {
        const res = await send({
          consents: OWN_TICKS[action].map((k) => tick(k)),
        });
        expect(res.status).toBe(500);
      });
      expect(await entityCount()).toBe(0);
      expect(await consentRows(caller.userId)).toHaveLength(0);
    });

    it("refuses a suspended account (403 ACCOUNT_SUSPENDED) and stores nothing", async () => {
      const { caller, send, entityCount } = await setup(action);
      await prisma.user.update({
        where: { id: caller.userId },
        data: { suspendedAt: new Date(), suspensionReason: "Spam" },
      });
      const res = await send({
        consents: OWN_TICKS[action].map((k) => tick(k)),
      });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe("ACCOUNT_SUSPENDED");
      expect(await entityCount()).toBe(0);
      expect(await consentRows(caller.userId)).toHaveLength(0);
    });

    it("refuses the other mobile role and an admin (403) and stores nothing", async () => {
      const { send, entityCount } = await setup(action);
      const others: Party[] = [await makeUser("ADMIN")];
      // Report is open to both mobile roles; the other three take one.
      if (action === "apply") others.push(await makeProducer());
      if (action === "submit" || action === "book") {
        others.push(await makeTalent());
      }
      for (const other of others) {
        const res = await send(
          { consents: OWN_TICKS[action].map((k) => tick(k)) },
          other,
        );
        expect(res.status).toBe(403);
        expect(res.body.code).toBe("FORBIDDEN");
      }
      expect(await entityCount()).toBe(0);
      expect(await prisma.userConsent.count()).toBe(0);
    });
  });

  // ---------------------------------------------------------------------------
  // A refused action stores nothing
  // ---------------------------------------------------------------------------

  describe("a refused action stores no tick", () => {
    it("apply to a closed role", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const { roleId } = await makeProject(producer.producerId, "PUBLISHED");
      await prisma.role.update({
        where: { id: roleId },
        data: { closedAt: new Date() },
      });
      const res = await request(server)
        .post(`/v1/roles/${roleId}/applications`)
        .set(auth(talent.token))
        .send({ consents: [tick("APPLY_SHARE_PROFILE")] });
      expect(res.status).toBeGreaterThanOrEqual(400);
      expect(res.status).toBeLessThan(500);
      expect(await consentRows(talent.userId)).toHaveLength(0);
    });

    it("send offer on an application no longer shortlisted", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const applicationId = await shortlisted(producer, talent);
      await prisma.application.update({
        where: { id: applicationId },
        data: { status: "WITHDRAWN" },
      });
      const res = await request(server)
        .post(`/v1/applications/${applicationId}/book`)
        .set(auth(producer.token))
        .send({ consents: [tick("OFFER_NO_PAYMENTS_OR_CONTRACTS")] });
      expect(res.status).toBe(409);
      expect(await consentRows(producer.userId)).toHaveLength(0);
    });

    it("submit of another producer's draft: 404, nothing moves or is stored", async () => {
      const { send, entityCount } = await setup("submit");
      const stranger = await makeProducer();
      const res = await send(
        { consents: [tick("PROJECT_LEGITIMATE_CASTING")] },
        stranger,
      );
      expect(res.status).toBe(404);
      expect(res.body.code).toBe("NOT_FOUND");
      expect(await entityCount()).toBe(0);
      expect(await prisma.userConsent.count()).toBe(0);
    });

    it("submit of a project deleted after the service read it: 404, no tick", async () => {
      const producer = await makeProducer();
      const { projectId } = await makeProject(producer.producerId, "DRAFT");
      await prisma.project.update({
        where: { id: projectId },
        data: { deletedAt: new Date() },
      });
      // The repository write the service calls after its own read.
      await expect(
        ctx.app.get(ProjectRepository).submit(
          projectId,
          { status: "PENDING_REVIEW", submittedAt: new Date() },
          {
            userId: producer.userId,
            items: [{ kind: "PROJECT_LEGITIMATE_CASTING", version: V }],
          },
        ),
      ).rejects.toBeInstanceOf(NotFoundError);
      expect(
        (await prisma.project.findUniqueOrThrow({ where: { id: projectId } }))
          .status,
      ).toBe("DRAFT");
      expect(await prisma.userConsent.count()).toBe(0);
    });

    it("a second submit of a project already in review", async () => {
      const { caller, send } = await setup("submit");
      const body = { consents: [tick("PROJECT_LEGITIMATE_CASTING")] };
      expect((await send(body)).status).toBe(201);
      const again = await send(body);
      expect(again.status).toBe(409);
      expect(again.body.code).toBe("PROJECT_INVALID_TRANSITION");
      expect(await consentRows(caller.userId)).toHaveLength(1);
    });

    it("a repeat report answered with the existing open report", async () => {
      const { caller, send, entityCount } = await setup("report");
      const body = { consents: [tick("REPORT_GOOD_FAITH")] };
      const first = await send(body);
      const again = await send(body);
      expect(again.status).toBe(201);
      expect(again.body.id).toBe(first.body.id);
      expect(await entityCount()).toBe(1);
      const rows = await consentRows(caller.userId);
      expect(rows).toHaveLength(1);
      expect(rows[0].contextId).toBe(first.body.id);
    });
  });

  // ---------------------------------------------------------------------------
  // Report: the priority bump goes with the report and its tick
  // ---------------------------------------------------------------------------

  describe("report priority bump", () => {
    // Two open reports from other accounts: the third raises the subject.
    async function subjectWithTwoReports(): Promise<{
      send: (body: Record<string, unknown>) => request.Test;
      priorities: () => Promise<string[]>;
    }> {
      const { send } = await setup("report");
      const projectId = (
        await prisma.project.findFirstOrThrow({ select: { id: true } })
      ).id;
      for (let i = 0; i < 2; i += 1) {
        const reporter = await makeTalent();
        await prisma.report.create({
          data: {
            reporterId: reporter.userId,
            subjectType: "PROJECT",
            subjectId: projectId,
            reason: "SPAM",
          },
        });
      }
      return {
        send,
        priorities: async () =>
          (
            await prisma.report.findMany({
              where: { subjectId: projectId },
              orderBy: { createdAt: "asc" },
            })
          ).map((r) => r.priority),
      };
    }

    it("raises the subject's open reports with the ticked report", async () => {
      const { send, priorities } = await subjectWithTwoReports();
      const res = await send({ consents: [tick("REPORT_GOOD_FAITH")] });
      expect(res.status).toBe(201);
      expect(await priorities()).toEqual(["HIGH", "HIGH", "HIGH"]);
      expect(await prisma.userConsent.count()).toBe(1);
    });

    it("still raises them for an old build (no tick)", async () => {
      const { send, priorities } = await subjectWithTwoReports();
      expect((await send({})).status).toBe(201);
      expect(await priorities()).toEqual(["HIGH", "HIGH", "HIGH"]);
    });

    it("undoes the raise when the tick cannot be stored", async () => {
      const { send, priorities } = await subjectWithTwoReports();
      await withConsentWritesRefused(async () => {
        const res = await send({ consents: [tick("REPORT_GOOD_FAITH")] });
        expect(res.status).toBe(500);
      });
      expect(await priorities()).toEqual(["NORMAL", "NORMAL"]);
      expect(await prisma.userConsent.count()).toBe(0);
    });
  });

  // ---------------------------------------------------------------------------
  // Races
  // ---------------------------------------------------------------------------

  describe("races", () => {
    it("two concurrent applies: one application, the winner's ticks only", async () => {
      const { caller, send, entityCount } = await setup("apply");
      const body = { consents: OWN_TICKS.apply.map((k) => tick(k)) };
      const results = await Promise.all([send(body), send(body), send(body)]);
      const statuses = results.map((r) => r.status).sort();
      expect(statuses).toEqual([201, 409, 409]);
      const winner = results.find((r) => r.status === 201)!;
      expect(await entityCount()).toBe(1);
      const rows = await consentRows(caller.userId);
      expect(rows).toHaveLength(2);
      expect(new Set(rows.map((r) => r.contextId))).toEqual(
        new Set([winner.body.id]),
      );
    });

    it("two concurrent submits: one moves the project and stores one tick", async () => {
      const { caller, send, entityCount } = await setup("submit");
      const body = { consents: [tick("PROJECT_LEGITIMATE_CASTING")] };
      const results = await Promise.all([send(body), send(body), send(body)]);
      const statuses = results.map((r) => r.status).sort();
      expect(statuses).toEqual([201, 409, 409]);
      for (const loser of results.filter((r) => r.status === 409)) {
        expect(loser.body.code).toBe("PROJECT_INVALID_TRANSITION");
      }
      expect(await entityCount()).toBe(1);
      expect(await consentRows(caller.userId)).toHaveLength(1);
    });

    it("two concurrent offers: one booking, one tick", async () => {
      const { caller, send, entityCount } = await setup("book");
      const body = { consents: [tick("OFFER_NO_PAYMENTS_OR_CONTRACTS")] };
      const results = await Promise.all([send(body), send(body)]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(await entityCount()).toBe(1);
      const rows = await consentRows(caller.userId);
      expect(rows).toHaveLength(1);
      expect(rows[0].contextId).toBe(
        results.find((r) => r.status === 201)!.body.id,
      );
    });
  });

  // ---------------------------------------------------------------------------
  // GET /v1/me/consents
  // ---------------------------------------------------------------------------

  describe("GET /v1/me/consents", () => {
    const list = (token: string, query = "") =>
      request(server).get(`/v1/me/consents${query}`).set(auth(token));

    it("lists only the caller's rows, newest first, legal rows with no context", async () => {
      const apply = await setup("apply");
      const report = await setup("report");
      const legalAt = new Date(Date.now() - DAY);
      await prisma.userConsent.create({
        data: {
          userId: apply.caller.userId,
          doc: "TERMS",
          version: "2026-07-27-placeholder",
          locale: "en",
          acceptedAt: legalAt,
        },
      });
      const applied = await apply.send({
        consents: OWN_TICKS.apply.map((k) => tick(k)),
      });
      await report.send({ consents: [tick("REPORT_GOOD_FAITH")] });

      const res = await list(apply.caller.token).expect(200);
      const items = res.body.items as ConsentItem[];
      expect(res.body.nextCursor).toBeNull();
      expect(items).toHaveLength(3);
      expect(
        items
          .slice(0, 2)
          .map((i) => i.kind)
          .sort(),
      ).toEqual(OWN_TICKS.apply);
      for (const item of items.slice(0, 2)) {
        expect(item).toEqual({
          id: expect.any(String),
          kind: expect.any(String),
          version: V,
          locale: "ar",
          acceptedAt: expect.any(String),
          context: { type: "APPLICATION", id: applied.body.id },
        });
      }
      expect(items[2]).toEqual({
        id: expect.any(String),
        kind: "TERMS",
        version: "2026-07-27-placeholder",
        locale: "en",
        acceptedAt: legalAt.toISOString(),
        context: null,
      });

      // The reporter sees only their own tick.
      const other = (await list(report.caller.token).expect(200)).body
        .items as ConsentItem[];
      expect(other.map((i) => i.kind)).toEqual(["REPORT_GOOD_FAITH"]);
    });

    it("pages with a cursor without gaps or repeats", async () => {
      const talent = await makeTalent();
      const base = Date.now() - 10 * DAY;
      // Two rows share a timestamp, so the id breaks the tie.
      const times = [0, 1, 1, 2, 3].map((d) => new Date(base + d * DAY));
      for (const acceptedAt of times) {
        await prisma.userConsent.create({
          data: {
            userId: talent.userId,
            doc: "REPORT_GOOD_FAITH",
            version: V,
            locale: "ar",
            acceptedAt,
            contextType: "REPORT",
            contextId: `r-${acceptedAt.getTime()}`,
          },
        });
      }
      const all = await prisma.userConsent.findMany({
        where: { userId: talent.userId },
        orderBy: [{ acceptedAt: "desc" }, { id: "desc" }],
      });

      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const query: string = `?limit=2${cursor ? `&cursor=${cursor}` : ""}`;
        const res = await list(talent.token, query).expect(200);
        seen.push(...(res.body.items as ConsentItem[]).map((i) => i.id));
        cursor = res.body.nextCursor as string | null;
        pages += 1;
      } while (cursor);
      expect(pages).toBe(3);
      expect(seen).toEqual(all.map((r) => r.id));
    });

    it("answers an empty list to a user with nothing stored", async () => {
      const producer = await makeProducer();
      const res = await list(producer.token).expect(200);
      expect(res.body).toEqual({ items: [], nextCursor: null });
    });

    it.each([
      ["limit=0", "?limit=0"],
      ["limit=51", "?limit=51"],
      ["a malformed cursor", "?cursor=not-a-cursor"],
    ])("refuses %s with 400 VALIDATION_FAILED", async (_label, query) => {
      const talent = await makeTalent();
      const res = await list(talent.token, query).expect(400);
      expect(res.body.code).toBe("VALIDATION_FAILED");
    });

    it("needs a token (401) and refuses an admin (403)", async () => {
      await request(server).get("/v1/me/consents").expect(401);
      const admin = await makeUser("ADMIN");
      const res = await list(admin.token).expect(403);
      expect(res.body.code).toBe("FORBIDDEN");
    });

    it("still reads for a suspended account", async () => {
      const talent = await makeTalent({
        suspendedAt: new Date(),
        suspensionReason: "Spam",
      });
      await list(talent.token).expect(200);
    });
  });

  // ---------------------------------------------------------------------------
  // Migration 20261221130000_ux_b5_consents
  // ---------------------------------------------------------------------------

  describe("migration", () => {
    it("keeps legal rows as they were (no context) and refuses a half context", async () => {
      const talent = await makeTalent();
      // A Terms row as sign-up wrote it before this migration.
      await prisma.$executeRawUnsafe(
        `INSERT INTO "UserConsent" ("id", "userId", "doc", "version", "locale")
         VALUES ('legacy-terms', $1, 'TERMS', '2026-07-27-placeholder', 'ar')`,
        talent.userId,
      );
      const legacy = await prisma.userConsent.findUniqueOrThrow({
        where: { id: "legacy-terms" },
      });
      expect(legacy).toMatchObject({ contextType: null, contextId: null });

      for (const [type, id] of [
        ["'REPORT'", "NULL"],
        ["NULL", "'r1'"],
      ]) {
        await expect(
          prisma.$executeRawUnsafe(
            `INSERT INTO "UserConsent"
               ("id", "userId", "doc", "version", "locale", "contextType", "contextId")
             VALUES ('half-${type.length}', $1, 'REPORT_GOOD_FAITH', '${V}', 'ar', ${type}, ${id})`,
            talent.userId,
          ),
        ).rejects.toThrow(/UserConsent_context_pair_check/);
      }
    });

    it("drops a user's rows with the user (cascade)", async () => {
      const { caller, send } = await setup("report");
      await send({ consents: [tick("REPORT_GOOD_FAITH")] });
      expect(await consentRows(caller.userId)).toHaveLength(1);
      await prisma.user.delete({ where: { id: caller.userId } });
      expect(await consentRows(caller.userId)).toHaveLength(0);
    });
  });
});
