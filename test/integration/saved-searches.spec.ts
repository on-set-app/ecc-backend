// =============================================================================
// ON-SET 2 (T-04 / T-05) — saved searches and their alert sweeps, end to end
// against a real Postgres:
//   - the talent's CRUD surface: default DAILY, newest first, immutable
//     filters, 404 for someone else's search, 409 at the cap, /seen
//   - a real role going live through project approval is alerted once, as
//     one notification for the search, with the feed's own rules applied
//     (other category, blocked producer, closed role are not counted)
//   - a retried sweep does not notify again; OFF searches are never swept
//
// Run against a private database so parallel agents do not collide:
//   TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5433/ecc_test_w2search?schema=public
// =============================================================================
import request from "supertest";
import type { Server } from "node:http";

import { SAVED_SEARCHES_MAX_PER_TALENT } from "@shared";
import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { ProjectModerationService } from "../../src/modules/project/project-moderation.service";
import { SavedSearchAlertService } from "../../src/modules/saved-search/saved-search-alert.service";
import { SavedSearchCron } from "../../src/modules/saved-search/saved-search.cron";
import { SAVED_SEARCH_MIN_ALERT_GAP_MS } from "../../src/modules/saved-search/saved-search.constants";
import { createTestApp, type TestApp } from "../helpers/test-app";

interface Actor {
  readonly userId: string;
  readonly token: string;
}
interface TalentActor extends Actor {
  readonly talentId: string;
}
interface ProducerActor extends Actor {
  readonly producerId: string;
}

const BASE = "/v1/talents/me/saved-searches";
const MINUTE = 60_000;

describe("integration — saved searches + alerts", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let tokens: TokenService;
  let server: Server;
  let alerts: SavedSearchAlertService;
  let moderation: ProjectModerationService;
  let phoneSeq = 0;

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    tokens = ctx.app.get(TokenService);
    server = ctx.app.getHttpServer() as Server;
    alerts = ctx.app.get(SavedSearchAlertService);
    moderation = ctx.app.get(ProjectModerationService);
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

  // ===========================================================================
  // Fixtures
  // ===========================================================================

  function nextPhone(): string {
    phoneSeq += 1;
    return `+2012${String(phoneSeq).padStart(8, "0")}`;
  }

  async function makeTalent(): Promise<TalentActor> {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        role: "TALENT",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    const talent = await prisma.talentProfile.create({
      data: {
        userId: user.id,
        displayName: `Talent ${phoneSeq}`,
        dob: new Date("1995-06-15T00:00:00.000Z"),
        gender: "MALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR"],
        languages: ["ARABIC"],
        skills: [],
        dialects: [],
        openToTravel: false,
      },
    });
    const token = (await tokens.issuePair({ userId: user.id, role: "TALENT" }))
      .accessToken;
    return { userId: user.id, token, talentId: talent.id };
  }

  async function makeProducer(name = "Studio"): Promise<ProducerActor> {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        role: "PRODUCER",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    const producer = await prisma.producerProfile.create({
      data: {
        userId: user.id,
        companyName: name,
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified: true,
      },
    });
    const token = (
      await tokens.issuePair({ userId: user.id, role: "PRODUCER" })
    ).accessToken;
    return { userId: user.id, token, producerId: producer.id };
  }

  async function makeAdmin(): Promise<string> {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        role: "ADMIN",
        roleConfirmedAt: new Date(),
      },
    });
    return user.id;
  }

  /** A project waiting in review, with one role per entry in `roles`. */
  async function makePendingProject(
    producer: ProducerActor,
    roles: ReadonlyArray<{
      title: string;
      category: "ACTOR" | "MODEL";
      closed?: boolean;
    }>,
  ): Promise<{ projectId: string; roleIds: string[] }> {
    const project = await prisma.project.create({
      data: {
        producerId: producer.producerId,
        title: "Cairo Nights",
        type: "FILM",
        description: "A long enough description to satisfy the schema.",
        city: "Cairo",
        governorate: "Cairo",
        status: "PENDING_REVIEW",
        submittedAt: new Date(),
        // Round 4 (G): a first approval re-checks the deadline.
        applyDeadline: new Date(Date.now() + 14 * 86_400_000),
      },
    });
    const roleIds: string[] = [];
    for (const r of roles) {
      const role = await prisma.role.create({
        data: {
          projectId: project.id,
          title: r.title,
          headcount: 1,
          gender: "MALE",
          category: r.category,
          categories: [r.category],
          requiredSkills: [],
          dialects: [],
          payStatus: "PAID",
          payAmountEgp: 5000,
          description: "A role description long enough.",
          ...(r.closed ? { closedAt: new Date() } : {}),
        },
      });
      roleIds.push(role.id);
    }
    return { projectId: project.id, roleIds };
  }

  /** Back-date a search so it is due on the next sweep. */
  async function backdate(searchId: string, minutes: number): Promise<void> {
    await prisma.savedSearch.update({
      where: { id: searchId },
      data: { createdAt: new Date(Date.now() - minutes * MINUTE) },
    });
  }

  function api(actor: Actor) {
    const auth = (r: request.Test) =>
      r.set("Authorization", `Bearer ${actor.token}`);
    return {
      list: () => auth(request(server).get(BASE)),
      create: (body: object) => auth(request(server).post(BASE).send(body)),
      patch: (id: string, body: object) =>
        auth(request(server).patch(`${BASE}/${id}`).send(body)),
      remove: (id: string) => auth(request(server).delete(`${BASE}/${id}`)),
      seen: (id: string) => auth(request(server).post(`${BASE}/${id}/seen`)),
    };
  }

  async function matchNotifications(userId: string) {
    return prisma.notification.findMany({
      where: { userId, type: "SAVED_SEARCH_MATCH" },
    });
  }

  // ===========================================================================
  // CRUD
  // ===========================================================================

  it("creates with DAILY by default and lists newest first", async () => {
    const talent = await makeTalent();
    const first = await api(talent)
      .create({ name: "Actor · Cairo", filters: { category: "ACTOR" } })
      .expect(201);
    expect(first.body).toMatchObject({
      name: "Actor · Cairo",
      filters: { category: "ACTOR" },
      frequency: "DAILY",
      newMatchCount: 0,
      lastAlertedAt: null,
    });
    const second = await api(talent)
      .create({
        name: "Model",
        filters: { category: "MODEL" },
        frequency: "INSTANT",
      })
      .expect(201);

    const list = await api(talent).list().expect(200);
    expect(list.body.items.map((s: { id: string }) => s.id)).toEqual([
      second.body.id,
      first.body.id,
    ]);
  });

  it("refuses filters the feed would refuse, and refuses changing filters", async () => {
    const talent = await makeTalent();
    await api(talent)
      .create({ name: "x", filters: { governorate: "Atlantis" } })
      .expect(400);
    await api(talent)
      .create({ name: "x", filters: { sort: "NEWEST" } })
      .expect(400);
    const created = await api(talent)
      .create({ name: "x", filters: {} })
      .expect(201);
    await api(talent)
      .patch(created.body.id, { filters: { category: "MODEL" } })
      .expect(400);
    const renamed = await api(talent)
      .patch(created.body.id, { name: "Renamed", frequency: "OFF" })
      .expect(200);
    expect(renamed.body).toMatchObject({ name: "Renamed", frequency: "OFF" });
  });

  it("answers 404 for another talent's search and 403 for a producer", async () => {
    const owner = await makeTalent();
    const other = await makeTalent();
    const producer = await makeProducer();
    const created = await api(owner)
      .create({ name: "Mine", filters: {} })
      .expect(201);

    await api(other).patch(created.body.id, { name: "Stolen" }).expect(404);
    await api(other).remove(created.body.id).expect(404);
    await api(other).seen(created.body.id).expect(404);
    expect((await api(other).list().expect(200)).body.items).toEqual([]);
    await api(producer).list().expect(403);
  });

  it("caps searches per talent with 409 SAVED_SEARCH_LIMIT", async () => {
    const talent = await makeTalent();
    await prisma.savedSearch.createMany({
      data: Array.from({ length: SAVED_SEARCHES_MAX_PER_TALENT }, (_, i) => ({
        talentId: talent.talentId,
        name: `S${i}`,
        filters: {},
      })),
    });
    const res = await api(talent)
      .create({ name: "One too many", filters: {} })
      .expect(409);
    expect(res.body.code).toBe("SAVED_SEARCH_LIMIT");
  });

  it("deletes (204) and clears the new-match badge on /seen", async () => {
    const talent = await makeTalent();
    const created = await api(talent)
      .create({ name: "x", filters: {} })
      .expect(201);
    await prisma.savedSearch.update({
      where: { id: created.body.id },
      data: { newMatchCount: 3 },
    });
    const seen = await api(talent).seen(created.body.id).expect(200);
    expect(seen.body.newMatchCount).toBe(0);
    await api(talent).remove(created.body.id).expect(204);
    await api(talent).remove(created.body.id).expect(404);
  });

  // ===========================================================================
  // Alerts
  // ===========================================================================

  it("alerts once for a role that went live through approval, using the feed's rules", async () => {
    const talent = await makeTalent();
    const producer = await makeProducer("Mizan");
    const blocked = await makeProducer("Blocked Co");
    const admin = await makeAdmin();
    await prisma.talentProfile.update({
      where: { id: talent.talentId },
      data: { blockedProducers: [blocked.producerId] },
    });

    const instant = await api(talent)
      .create({
        name: "Actor · Cairo",
        filters: { category: "ACTOR", governorate: "Cairo" },
        frequency: "INSTANT",
      })
      .expect(201);
    const off = await api(talent)
      .create({ name: "Off", filters: {}, frequency: "OFF" })
      .expect(201);
    await backdate(instant.body.id, 30);
    await backdate(off.body.id, 30);

    // One match; a MODEL role, a closed ACTOR role and a blocked producer's
    // ACTOR role must not count.
    const live = await makePendingProject(producer, [
      { title: "Lead", category: "ACTOR" },
      { title: "Runway", category: "MODEL" },
      { title: "Cut", category: "ACTOR", closed: true },
    ]);
    const hidden = await makePendingProject(blocked, [
      { title: "Blocked lead", category: "ACTOR" },
    ]);
    await moderation.approve(live.projectId, admin);
    await moderation.approve(hidden.projectId, admin);

    // The sweep's cutoff trails "now" by a minute; run it a little later.
    const later = new Date(Date.now() + 2 * MINUTE);
    const first = await alerts.sweep("INSTANT", later);
    expect(first.notified).toBe(1);

    const rows = await matchNotifications(talent.userId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      subjectType: "saved_search",
      subjectId: instant.body.id,
      actionRoute: `/saved?seg=searches&search=${instant.body.id}`,
      title: "New role for “Actor · Cairo”",
    });
    expect(rows[0].params).toMatchObject({
      count: "1",
      search: "Actor · Cairo",
    });

    const after = await prisma.savedSearch.findUniqueOrThrow({
      where: { id: instant.body.id },
    });
    expect(after.newMatchCount).toBe(1);
    expect(after.lastAlertedAt?.getTime()).toBe(later.getTime() - MINUTE);

    // A retry of the same tick: nothing is due, nothing is sent.
    const retry = await alerts.sweep("INSTANT", later);
    expect(retry).toEqual({ swept: 0, notified: 0, capped: false });

    // The next tick: no role went live since the cursor (early exit).
    const nextTick = new Date(
      later.getTime() + SAVED_SEARCH_MIN_ALERT_GAP_MS.INSTANT + MINUTE,
    );
    const next = await alerts.sweep("INSTANT", nextTick);
    expect(next.notified).toBe(0);
    expect(await matchNotifications(talent.userId)).toHaveLength(1);

    // OFF is never swept: its cursor never moved.
    const offRow = await prisma.savedSearch.findUniqueOrThrow({
      where: { id: off.body.id },
    });
    expect(offRow.lastAlertedAt).toBeNull();
    expect(offRow.newMatchCount).toBe(0);
  });

  // 2026-12-22: saved-search alerts are off. The scheduled jobs (what Cloud
  // Scheduler and the in-process timers run) send nothing and move nothing;
  // the alert service itself is kept, and is what the tests above exercise.
  it("alerts off: the scheduled sweeps send nothing and leave every search as it was", async () => {
    const talent = await makeTalent();
    const producer = await makeProducer("Mizan");
    const admin = await makeAdmin();
    const instant = await api(talent)
      .create({
        name: "Actor · Cairo",
        filters: { category: "ACTOR", governorate: "Cairo" },
        frequency: "INSTANT",
      })
      .expect(201);
    const daily = await api(talent)
      .create({
        name: "Daily",
        filters: { category: "ACTOR" },
        frequency: "DAILY",
      })
      .expect(201);
    await backdate(instant.body.id, 30);
    await backdate(daily.body.id, 30 * 60);
    const live = await makePendingProject(producer, [
      { title: "Lead", category: "ACTOR" },
    ]);
    await moderation.approve(live.projectId, admin);

    const jobs = ctx.app.get(SavedSearchCron).cronJobs();
    expect(jobs.map((job) => job.name)).toEqual([
      "saved-search-instant",
      "saved-search-daily",
    ]);
    for (const job of jobs) await job.sweep();

    expect(await matchNotifications(talent.userId)).toHaveLength(0);
    for (const id of [instant.body.id, daily.body.id]) {
      const row = await prisma.savedSearch.findUniqueOrThrow({
        where: { id: id as string },
      });
      expect(row.lastAlertedAt).toBeNull();
      expect(row.newMatchCount).toBe(0);
    }
    // The endpoints 21.1 calls still answer.
    const list = await api(talent).list().expect(200);
    expect(list.body.items).toHaveLength(2);
  });

  it("does not alert a daily search on the instant sweep, nor twice in a day", async () => {
    const talent = await makeTalent();
    const producer = await makeProducer();
    const admin = await makeAdmin();
    const daily = await api(talent)
      .create({ name: "All", filters: {} })
      .expect(201);
    await backdate(daily.body.id, 21 * 60);
    const live = await makePendingProject(producer, [
      { title: "Lead", category: "ACTOR" },
      { title: "Second", category: "ACTOR" },
    ]);
    await moderation.approve(live.projectId, admin);
    const later = new Date(Date.now() + 2 * MINUTE);

    expect((await alerts.sweep("INSTANT", later)).notified).toBe(0);
    expect((await alerts.sweep("DAILY", later)).notified).toBe(1);
    expect((await alerts.sweep("DAILY", later)).notified).toBe(0);

    const rows = await matchNotifications(talent.userId);
    expect(rows).toHaveLength(1);
    expect(rows[0].params).toMatchObject({ count: "2" });
  });
});
