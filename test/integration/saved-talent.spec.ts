// =============================================================================
// Talent profile phase (B5) — saved talent for producers, end to end against
// a real Postgres:
//   POST   /v1/talents/:id/save            idempotent; the profile read's gate
//   DELETE /v1/talents/:id/save            idempotent; always allowed
//   GET    /v1/producers/me/saved-talent   newest first, keyset cursor, only
//                                          profiles the producer can open
//   TalentPublicView.saved                 producer viewers only
// The talent never sees a save: no key on their own view, no notification.
// =============================================================================
import request from "supertest";
import type { Server } from "node:http";

import type { Prisma, ProfileVisibility } from "@prisma/client";

import { SAVED_TALENT_MAX } from "@shared";
import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { TalentRepository } from "../../src/modules/talent/talent.repository";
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
interface SavedItem {
  id: string;
  savedAt: string;
  reel?: { durationSec: number | null } | null;
}

describe("integration — saved talent (B5)", () => {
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

  const nextPhone = () => `+2015${String(++phoneSeq).padStart(8, "0")}`;

  async function makeUser(
    role: "TALENT" | "PRODUCER" | "ADMIN",
  ): Promise<Party> {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        role,
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    const pair = await tokens.issuePair({ userId: user.id, role });
    return { userId: user.id, token: pair.accessToken };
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
    const user = await makeUser("TALENT");
    const talent = await prisma.talentProfile.create({
      data: {
        userId: user.userId,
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
    return { ...user, talentId: talent.id };
  }

  async function makeRole(producerId: string): Promise<string> {
    const project = await prisma.project.create({
      data: {
        producerId,
        title: "Cairo Nights",
        type: "FILM",
        description: "A feature film shooting in Cairo next spring.",
        city: "Cairo",
        governorate: "Cairo",
        status: "PUBLISHED",
        rolesFrozen: true,
        applyDeadline: new Date(Date.now() + 14 * 86_400_000),
        moderatedBy: "admin-user-id",
        moderatedAt: new Date(),
        roles: {
          create: {
            title: "Lead",
            category: "ACTOR",
            categories: ["ACTOR"],
            headcount: 1,
            gender: "FEMALE",
            payStatus: "PAID",
            payAmountEgp: 5000,
            description: "The lead role.",
          },
        },
      },
      include: { roles: true },
    });
    return project.roles[0].id;
  }

  function apply(
    talentId: string,
    roleId: string,
    status: "SUBMITTED" | "WITHDRAWN" | "BOOKED" = "SUBMITTED",
  ) {
    return prisma.application.create({
      data: { talentId, roleId, selectedMediaIds: [], status },
    });
  }

  async function booking(
    talentId: string,
    producer: Producer,
    status: "ISSUED" | "ACCEPTED" | "DECLINED" | "CANCELLED" = "ACCEPTED",
    applicationStatus: "BOOKED" | "WITHDRAWN" = "BOOKED",
  ) {
    const roleId = await makeRole(producer.producerId);
    const application = await apply(talentId, roleId, applicationStatus);
    await prisma.booking.create({
      data: {
        applicationId: application.id,
        roleId,
        talentId,
        producerId: producer.producerId,
        agreedPayStatus: "PAID",
        status,
      },
    });
  }

  const acceptedBooking = (talentId: string, producer: Producer) =>
    booking(talentId, producer);

  function updateTalent(
    talentId: string,
    data: Prisma.TalentProfileUpdateInput,
  ) {
    return prisma.talentProfile.update({ where: { id: talentId }, data });
  }

  /** Saved rows put straight in, at a chosen time (ordering and cap tests). */
  function seedSave(producerId: string, talentId: string, createdAt: Date) {
    return prisma.savedTalent.create({
      data: { producerId, talentId, createdAt },
    });
  }

  // ---------------------------------------------------------------------------
  // HTTP
  // ---------------------------------------------------------------------------

  const auth = (call: request.Test, token?: string) =>
    token ? call.set("Authorization", `Bearer ${token}`) : call;
  const save = (talentId: string, token?: string) =>
    auth(request(server).post(`/v1/talents/${talentId}/save`), token);
  const unsave = (talentId: string, token?: string) =>
    auth(request(server).delete(`/v1/talents/${talentId}/save`), token);
  const list = (token?: string, query: Record<string, string | number> = {}) =>
    auth(
      request(server).get("/v1/producers/me/saved-talent").query(query),
      token,
    );
  const readProfile = (talentId: string, token?: string) =>
    auth(request(server).get(`/v1/public/talents/${talentId}`), token);

  async function listIds(
    token: string,
    query: Record<string, string | number> = {},
  ): Promise<string[]> {
    const res = await list(token, { limit: 50, ...query }).expect(200);
    return (res.body.items as SavedItem[]).map((i) => i.id);
  }

  /** Every page with `limit`, following nextCursor to the end. */
  async function allPages(token: string, limit: number): Promise<string[][]> {
    const pages: string[][] = [];
    let cursor: string | null = null;
    do {
      const res = await list(token, {
        limit,
        ...(cursor ? { cursor } : {}),
      }).expect(200);
      pages.push((res.body.items as SavedItem[]).map((i) => i.id));
      cursor = res.body.nextCursor as string | null;
    } while (cursor && pages.length < 50);
    return pages;
  }

  const savedRowCount = (producerId: string) =>
    prisma.savedTalent.count({ where: { producerId } });

  // ---------------------------------------------------------------------------
  // Auth
  // ---------------------------------------------------------------------------

  describe("auth", () => {
    it("answers 401 without a token on all three routes", async () => {
      const talent = await makeTalent();
      await save(talent.talentId).expect(401);
      await unsave(talent.talentId).expect(401);
      await list().expect(401);
    });

    it.each(["TALENT", "ADMIN"] as const)(
      "refuses a %s token with 403 on all three routes",
      async (role) => {
        const talent = await makeTalent();
        const other = await makeUser(role);
        await save(talent.talentId, other.token).expect(403);
        await unsave(talent.talentId, other.token).expect(403);
        await list(other.token).expect(403);
        expect(await prisma.savedTalent.count()).toBe(0);
      },
    );

    it("refuses the talent saving themselves (a talent token, 403)", async () => {
      const talent = await makeTalent();
      await save(talent.talentId, talent.token).expect(403);
    });

    it("answers a producer without a producer profile as the profile read does on save, 200 on unsave, 404 on the list", async () => {
      const producerUser = await makeUser("PRODUCER");
      const cases = [
        [await makeTalent(), 403, "PRODUCER_NOT_APPROVED_FOR_SEARCH"],
        [
          await makeTalent({ visibility: "HIDDEN" }),
          404,
          "TALENT_PROFILE_UNAVAILABLE",
        ],
        [await makeTalent({ deletedAt: new Date() }), 404, "NOT_FOUND"],
      ] as const;
      for (const [talent, status, code] of cases) {
        const read = await readProfile(talent.talentId, producerUser.token);
        const res = await save(talent.talentId, producerUser.token);
        expect({ status: res.status, code: res.body.code }).toEqual({
          status,
          code,
        });
        expect({ status: read.status, code: read.body.code }).toEqual({
          status,
          code,
        });
        await unsave(talent.talentId, producerUser.token)
          .expect(200)
          .expect({ saved: false });
      }
      const missing = await save("no-such-talent", producerUser.token);
      expect({ status: missing.status, code: missing.body.code }).toEqual({
        status: 404,
        code: "NOT_FOUND",
      });

      const listed = await list(producerUser.token).expect(404);
      expect(listed.body.code).toBe("NOT_FOUND");
      expect(await prisma.savedTalent.count()).toBe(0);
    });

    it("lists only the caller's own saves", async () => {
      const mine = await makeProducer();
      const theirs = await makeProducer();
      const a = await makeTalent();
      const b = await makeTalent();
      await save(a.talentId, mine.token).expect(200);
      await save(b.talentId, theirs.token).expect(200);
      expect(await listIds(mine.token)).toEqual([a.talentId]);
      expect(await listIds(theirs.token)).toEqual([b.talentId]);
      // Unsaving someone else's save is a no-op on theirs.
      await unsave(b.talentId, mine.token).expect(200);
      expect(await listIds(theirs.token)).toEqual([b.talentId]);
    });
  });

  // ---------------------------------------------------------------------------
  // Save / unsave
  // ---------------------------------------------------------------------------

  describe("save and unsave", () => {
    it("saves once and answers the original savedAt on a repeat", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();

      const first = await save(talent.talentId, producer.token).expect(200);
      expect(first.body).toEqual({
        saved: true,
        savedAt: expect.any(String),
      });
      expect(Number.isNaN(Date.parse(first.body.savedAt))).toBe(false);

      await new Promise((r) => setTimeout(r, 5));
      const again = await save(talent.talentId, producer.token).expect(200);
      expect(again.body).toEqual(first.body);
      expect(await savedRowCount(producer.producerId)).toBe(1);
    });

    it("unsaves idempotently, also when nothing was saved", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      await save(talent.talentId, producer.token).expect(200);

      const res = await unsave(talent.talentId, producer.token).expect(200);
      expect(res.body).toEqual({ saved: false });
      await unsave(talent.talentId, producer.token)
        .expect(200)
        .expect({ saved: false });
      await unsave("no-such-talent", producer.token)
        .expect(200)
        .expect({ saved: false });
      expect(await savedRowCount(producer.producerId)).toBe(0);
    });

    it("gives a fresh savedAt after an unsave and a new save", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const first = await save(talent.talentId, producer.token).expect(200);
      await unsave(talent.talentId, producer.token).expect(200);
      await new Promise((r) => setTimeout(r, 5));
      const second = await save(talent.talentId, producer.token).expect(200);
      expect(Date.parse(second.body.savedAt)).toBeGreaterThan(
        Date.parse(first.body.savedAt),
      );
    });

    it("keeps one row when the same save races itself", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const results = await Promise.all(
        Array.from({ length: 6 }, () => save(talent.talentId, producer.token)),
      );
      expect(results.map((r) => r.status)).toEqual([
        200, 200, 200, 200, 200, 200,
      ]);
      const savedAts = new Set(results.map((r) => r.body.savedAt as string));
      expect(savedAts.size).toBe(1);
      expect(await savedRowCount(producer.producerId)).toBe(1);
    });

    it("lets unsave remove a talent who since blocked the producer, was hidden or deleted", async () => {
      const producer = await makeProducer();
      const blocker = await makeTalent();
      const hidden = await makeTalent();
      const deleted = await makeTalent();
      for (const t of [blocker, hidden, deleted]) {
        await save(t.talentId, producer.token).expect(200);
      }

      await request(server)
        .post("/v1/talents/me/block")
        .set("Authorization", `Bearer ${blocker.token}`)
        .send({ producerId: producer.producerId })
        .expect(200);
      await updateTalent(hidden.talentId, { hiddenAt: new Date() });
      await updateTalent(deleted.talentId, { deletedAt: new Date() });

      for (const t of [blocker, hidden, deleted]) {
        await unsave(t.talentId, producer.token)
          .expect(200)
          .expect({ saved: false });
      }
      expect(await savedRowCount(producer.producerId)).toBe(0);
    });

    it("drops the row with the account when a talent is erased", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      await save(talent.talentId, producer.token).expect(200);
      await prisma.user.delete({ where: { id: talent.userId } });
      expect(await savedRowCount(producer.producerId)).toBe(0);
      await unsave(talent.talentId, producer.token).expect(200);
    });
  });

  // ---------------------------------------------------------------------------
  // Save gate = the profile read's gate
  // ---------------------------------------------------------------------------

  describe("saving needs the access the profile read needs", () => {
    /** Same status and code from the save as from GET /v1/public/talents/:id. */
    async function expectSameRefusal(
      talentId: string,
      producer: Producer,
      status: number,
      code: string,
    ) {
      const read = await readProfile(talentId, producer.token);
      expect({ status: read.status, code: read.body.code }).toEqual({
        status,
        code,
      });
      const res = await save(talentId, producer.token);
      expect({ status: res.status, code: res.body.code }).toEqual({
        status,
        code,
      });
      expect(await prisma.savedTalent.count({ where: { talentId } })).toBe(0);
    }

    it("refuses a talent who blocked the producer (TALENT_PROFILE_UNAVAILABLE)", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent({
        blockedProducers: [producer.producerId],
      });
      // Not saved before either: the block is not lifted by a repeat save.
      await expectSameRefusal(
        talent.talentId,
        producer,
        404,
        "TALENT_PROFILE_UNAVAILABLE",
      );
    });

    it("refuses an admin-hidden profile (TALENT_PROFILE_UNAVAILABLE)", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent({ hiddenAt: new Date() });
      await expectSameRefusal(
        talent.talentId,
        producer,
        404,
        "TALENT_PROFILE_UNAVAILABLE",
      );
    });

    it("refuses a deleted profile (NOT_FOUND)", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent({ deletedAt: new Date() });
      await expectSameRefusal(talent.talentId, producer, 404, "NOT_FOUND");
    });

    it("refuses an unknown id (NOT_FOUND)", async () => {
      const producer = await makeProducer();
      const res = await save("no-such-talent", producer.token).expect(404);
      expect(res.body.code).toBe("NOT_FOUND");
    });

    it.each(["HIDDEN", "APPLICATIONS_ONLY"] as const)(
      "refuses %s visibility without a relation (TALENT_PROFILE_UNAVAILABLE)",
      async (visibility) => {
        const producer = await makeProducer();
        const talent = await makeTalent({ visibility });
        await expectSameRefusal(
          talent.talentId,
          producer,
          404,
          "TALENT_PROFILE_UNAVAILABLE",
        );
      },
    );

    it("refuses a minor without approved guardian consent (TALENT_PROFILE_UNAVAILABLE)", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent({
        isMinor: true,
        guardianConsentStatus: "PENDING",
      });
      await expectSameRefusal(
        talent.talentId,
        producer,
        404,
        "TALENT_PROFILE_UNAVAILABLE",
      );
    });

    it("refuses a producer behind the search lock with the read's 403", async () => {
      const locked = await makeProducer({ canSearchTalent: false });
      const unverified = await makeProducer({
        canSearchTalent: false,
        verified: false,
      });
      const talent = await makeTalent();
      await expectSameRefusal(
        talent.talentId,
        locked,
        403,
        "PRODUCER_NOT_APPROVED_FOR_SEARCH",
      );
      await expectSameRefusal(
        talent.talentId,
        unverified,
        403,
        "PRODUCER_NOT_VERIFIED",
      );
    });

    it("saves where the read lets the producer in: an applicant, a booked talent, a locked producer's applicant", async () => {
      const producer = await makeProducer();
      const applicant = await makeTalent({ visibility: "APPLICATIONS_ONLY" });
      await apply(applicant.talentId, await makeRole(producer.producerId));
      const booked = await makeTalent({ visibility: "HIDDEN" });
      await acceptedBooking(booked.talentId, producer);

      const locked = await makeProducer({ canSearchTalent: false });
      const lockedApplicant = await makeTalent();
      await apply(lockedApplicant.talentId, await makeRole(locked.producerId));

      await save(applicant.talentId, producer.token).expect(200);
      await save(booked.talentId, producer.token).expect(200);
      await save(lockedApplicant.talentId, locked.token).expect(200);
    });
  });

  // ---------------------------------------------------------------------------
  // The cap
  // ---------------------------------------------------------------------------

  describe(`the cap (${SAVED_TALENT_MAX})`, () => {
    type Hide = Partial<Prisma.TalentProfileCreateManyInput>;
    let seedRun = 0;

    /** Every way a saved row drops out of the producer's list. */
    const hideWays = (producer: Producer): Hide[] => [
      { hiddenAt: new Date() },
      { blockedProducers: [producer.producerId] },
      { visibility: "HIDDEN" },
      { deletedAt: new Date() },
      { isMinor: true, guardianConsentStatus: "PENDING" },
    ];

    /** `count` hidden states, cycling through `ways`. */
    const hides = (ways: Hide[], count: number): Hide[] =>
      Array.from({ length: count }, (_, i) => ways[i % ways.length]);

    /**
     * `n` talents saved by the producer, put in with three statements. The
     * first `hidden.length` talents get those states (so the list leaves them
     * out); the rest are plain public profiles.
     */
    async function seedSaves(
      producer: Producer,
      n: number,
      hidden: Hide[] = [],
    ): Promise<string[]> {
      const runId = `${Date.now().toString(36)}${++seedRun}`;
      const phoneRun = String(seedRun % 10000).padStart(4, "0");
      const ids = Array.from({ length: n }, (_, i) => `cap-${runId}-${i}`);
      await prisma.user.createMany({
        data: ids.map((id, i) => ({
          id: `u-${id}`,
          phone: `+2016${phoneRun}${String(i).padStart(5, "0")}`,
          role: "TALENT" as const,
          roleConfirmedAt: new Date(),
          locale: "en",
        })),
      });
      await prisma.talentProfile.createMany({
        data: ids.map((id, i) => ({
          id,
          userId: `u-${id}`,
          displayName: id,
          dob: new Date("1995-06-15T00:00:00.000Z"),
          gender: "FEMALE" as const,
          city: "Cairo",
          governorate: "Cairo",
          categories: ["ACTOR" as const],
          languages: [],
          skills: [],
          dialects: [],
          ...hidden[i],
        })),
      });
      await prisma.savedTalent.createMany({
        data: ids.map((talentId) => ({
          producerId: producer.producerId,
          talentId,
        })),
      });
      return ids;
    }

    /** Every id the list shows, all pages; fails on a repeat. */
    async function listedIds(token: string): Promise<string[]> {
      const ids = (await allPages(token, 50)).flat();
      expect(new Set(ids).size).toBe(ids.length);
      return ids;
    }

    it("takes the last slot, refuses the next with 409 SAVED_TALENT_LIMIT, and frees a slot on unsave", async () => {
      const producer = await makeProducer();
      const existing = await seedSaves(producer, SAVED_TALENT_MAX - 1);
      const last = await makeTalent();
      const over = await makeTalent();

      await save(last.talentId, producer.token).expect(200);
      expect(await savedRowCount(producer.producerId)).toBe(SAVED_TALENT_MAX);

      const refused = await save(over.talentId, producer.token).expect(409);
      expect(refused.body.code).toBe("SAVED_TALENT_LIMIT");
      expect(refused.body.params).toEqual({ max: SAVED_TALENT_MAX });
      expect(await savedRowCount(producer.producerId)).toBe(SAVED_TALENT_MAX);

      // A repeat save at the cap is still the idempotent 200.
      await save(existing[0], producer.token).expect(200);

      await unsave(existing[0], producer.token).expect(200);
      await save(over.talentId, producer.token).expect(200);
      expect(await savedRowCount(producer.producerId)).toBe(SAVED_TALENT_MAX);
    });

    it("counts only the saves the list shows", async () => {
      const producer = await makeProducer();
      const hidden = 10;
      await seedSaves(
        producer,
        SAVED_TALENT_MAX,
        hides(hideWays(producer), hidden),
      );
      expect(await listedIds(producer.token)).toHaveLength(
        SAVED_TALENT_MAX - hidden,
      );

      // Saves go through until the list holds the cap.
      for (let i = 0; i < hidden; i++) {
        const next = await makeTalent();
        await save(next.talentId, producer.token).expect(200);
      }
      const over = await makeTalent();
      const refused = await save(over.talentId, producer.token).expect(409);
      expect(refused.body.code).toBe("SAVED_TALENT_LIMIT");

      expect(await listedIds(producer.token)).toHaveLength(SAVED_TALENT_MAX);
      expect(await savedRowCount(producer.producerId)).toBe(
        SAVED_TALENT_MAX + hidden,
      );
    });

    it("refuses a new save at the cap with hidden saves on top, and repeats an existing one", async () => {
      const producer = await makeProducer();
      const hidden = 5;
      const ids = await seedSaves(
        producer,
        SAVED_TALENT_MAX + hidden,
        hides(hideWays(producer), hidden),
      );
      expect(await listedIds(producer.token)).toHaveLength(SAVED_TALENT_MAX);

      const next = await makeTalent();
      const refused = await save(next.talentId, producer.token).expect(409);
      expect(refused.body.code).toBe("SAVED_TALENT_LIMIT");

      const shown = ids[hidden];
      const before = await prisma.savedTalent.findUniqueOrThrow({
        where: {
          producerId_talentId: {
            producerId: producer.producerId,
            talentId: shown,
          },
        },
      });
      const repeat = await save(shown, producer.token).expect(200);
      expect(repeat.body).toEqual({
        saved: true,
        savedAt: before.createdAt.toISOString(),
      });
      expect(await savedRowCount(producer.producerId)).toBe(
        SAVED_TALENT_MAX + hidden,
      );
    });

    it("lists every save that comes back past the cap, and refuses saves until the list is under it", async () => {
      const producer = await makeProducer();
      const hidden = 10;
      // Ways the talent can undo: unhide and unblock.
      const ids = await seedSaves(
        producer,
        SAVED_TALENT_MAX + hidden,
        hides(hideWays(producer).slice(0, 2), hidden),
      );
      expect(await listedIds(producer.token)).toHaveLength(SAVED_TALENT_MAX);

      await prisma.talentProfile.updateMany({
        where: { id: { in: ids.slice(0, hidden) } },
        data: { hiddenAt: null, blockedProducers: [] },
      });
      const listed = await listedIds(producer.token);
      expect(listed).toHaveLength(SAVED_TALENT_MAX + hidden);
      expect(new Set(listed)).toEqual(new Set(ids));

      const next = await makeTalent();
      await save(next.talentId, producer.token).expect(409);

      // Still refused at exactly the cap; one under it frees a slot.
      for (const id of ids.slice(0, hidden)) {
        await unsave(id, producer.token).expect(200);
      }
      await save(next.talentId, producer.token).expect(409);
      await unsave(ids[hidden], producer.token).expect(200);
      await save(next.talentId, producer.token).expect(200);
      expect(await listedIds(producer.token)).toHaveLength(SAVED_TALENT_MAX);
    });

    it("lets only one of two concurrent saves take the last listable slot", async () => {
      const producer = await makeProducer();
      const hidden = 5;
      await seedSaves(
        producer,
        SAVED_TALENT_MAX - 1 + hidden,
        hides(hideWays(producer), hidden),
      );
      const a = await makeTalent();
      const b = await makeTalent();

      // Hold the producer row so both saves are in flight before either
      // commits. With the save's lock they queue on it; without it both
      // would count 499 and then wait on the insert's key check.
      let release!: () => void;
      const released = new Promise<void>((r) => (release = r));
      let held!: () => void;
      const holding = new Promise<void>((r) => (held = r));
      const holder = prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM "ProducerProfile" WHERE "id" = ${producer.producerId} FOR UPDATE`;
          held();
          await released;
        },
        { timeout: 20_000 },
      );
      await holding;

      const racing = Promise.all([
        save(a.talentId, producer.token),
        save(b.talentId, producer.token),
      ]);
      let waiting = 0;
      for (let i = 0; i < 200 && waiting < 2; i++) {
        await new Promise((r) => setTimeout(r, 25));
        const [row] = await prisma.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`;
        waiting = row.n;
      }
      release();
      await holder;
      const results = await racing;

      expect(waiting).toBe(2);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await savedRowCount(producer.producerId)).toBe(
        SAVED_TALENT_MAX + hidden,
      );
      expect(await listedIds(producer.token)).toHaveLength(SAVED_TALENT_MAX);
    });
  });

  // ---------------------------------------------------------------------------
  // The list
  // ---------------------------------------------------------------------------

  describe("list order and paging", () => {
    it("lists newest save first with search-row fields, savedAt and the reel", async () => {
      const producer = await makeProducer();
      const older = await makeTalent();
      const newer = await makeTalent();
      await prisma.mediaAsset.create({
        data: {
          talentId: newer.talentId,
          kind: "VIDEO",
          url: "https://media.test/reel.mp4",
          isShowreel: true,
          durationMs: 42_400,
        },
      });
      await prisma.mediaAsset.create({
        data: {
          talentId: newer.talentId,
          kind: "IMAGE",
          url: "https://media.test/headshot.jpg",
          thumbUrl: "https://media.test/headshot-thumb.jpg",
          isPrimary: true,
        },
      });
      await save(older.talentId, producer.token).expect(200);
      await new Promise((r) => setTimeout(r, 5));
      const saved = await save(newer.talentId, producer.token).expect(200);

      const res = await list(producer.token).expect(200);
      expect(res.body.nextCursor).toBeNull();
      expect(res.body.items.map((i: SavedItem) => i.id)).toEqual([
        newer.talentId,
        older.talentId,
      ]);
      const top = res.body.items[0];
      expect(top).toMatchObject({
        id: newer.talentId,
        primaryPhotoUrl: "https://media.test/headshot-thumb.jpg",
        reel: { durationSec: 42 },
        savedAt: saved.body.savedAt,
      });
      for (const key of [
        "displayName",
        "categories",
        "ageBucket",
        "governorate",
        "city",
        "heightCm",
        "lastActiveBucket",
        "verified",
        "ratingAvg",
        "ratingCount",
      ]) {
        expect(top).toHaveProperty(key);
      }
      expect(res.body.items[1].reel).toBeNull();
      // Owner-only and full-profile keys stay out of a row.
      expect(top).not.toHaveProperty("bio");
      expect(top).not.toHaveProperty("blockedProducerIds");
      expect(top).not.toHaveProperty("saved");
    });

    it("pages with the cursor through equal timestamps without gaps or repeats", async () => {
      const producer = await makeProducer();
      const at = (minutes: number) =>
        new Date(Date.UTC(2026, 11, 1, 12, minutes));
      const talents: Talent[] = [];
      for (let i = 0; i < 7; i += 1) talents.push(await makeTalent());
      // Three saves share one timestamp: the id decides their order.
      const times = [at(1), at(2), at(3), at(3), at(3), at(4), at(5)];
      const rows = [];
      for (let i = 0; i < talents.length; i += 1) {
        rows.push(
          await seedSave(producer.producerId, talents[i].talentId, times[i]),
        );
      }
      const expected = [...rows]
        .sort(
          (a, b) =>
            b.createdAt.getTime() - a.createdAt.getTime() ||
            (a.id < b.id ? 1 : -1),
        )
        .map((r) => r.talentId);

      for (const limit of [1, 2, 3]) {
        const pages = await allPages(producer.token, limit);
        expect(pages.flat()).toEqual(expected);
        expect(pages.slice(0, -1).every((p) => p.length === limit)).toBe(true);
      }
    });

    it("keeps paging when the cursor row is unsaved between pages", async () => {
      const producer = await makeProducer();
      const talents: Talent[] = [];
      for (let i = 0; i < 4; i += 1) {
        const t = await makeTalent();
        talents.push(t);
        await seedSave(
          producer.producerId,
          t.talentId,
          new Date(Date.UTC(2026, 11, 1, 12, i)),
        );
      }
      const first = await list(producer.token, { limit: 2 }).expect(200);
      expect(first.body.items.map((i: SavedItem) => i.id)).toEqual([
        talents[3].talentId,
        talents[2].talentId,
      ]);
      await unsave(talents[2].talentId, producer.token).expect(200);
      const second = await list(producer.token, {
        limit: 2,
        cursor: first.body.nextCursor,
      }).expect(200);
      expect(second.body.items.map((i: SavedItem) => i.id)).toEqual([
        talents[1].talentId,
        talents[0].talentId,
      ]);
      expect(second.body.nextCursor).toBeNull();
    });

    it("validates limit (1–50, default 20) and the cursor", async () => {
      const producer = await makeProducer();
      for (let i = 0; i < 21; i += 1) {
        const t = await makeTalent();
        await seedSave(
          producer.producerId,
          t.talentId,
          new Date(Date.UTC(2026, 11, 1, 12, i)),
        );
      }
      const page = await list(producer.token).expect(200);
      expect(page.body.items).toHaveLength(20);
      expect(page.body.nextCursor).toEqual(expect.any(String));

      for (const limit of [0, 51, "x"]) {
        const res = await list(producer.token, { limit }).expect(400);
        expect(res.body.code).toBe("VALIDATION_FAILED");
      }
      await list(producer.token, { limit: 50 }).expect(200);

      const cursorOf = (sortValue: unknown) =>
        Buffer.from(JSON.stringify({ id: "x", sortValue })).toString(
          "base64url",
        );
      for (const cursor of [
        "garbage",
        cursorOf(undefined),
        cursorOf(12),
        cursorOf("yesterday"),
        cursorOf("2026-02-31T00:00:00.000Z"),
        // Dates `new Date` takes but Postgres cannot compare against.
        cursorOf("+200000-01-01T00:00:00.000Z"),
        cursorOf("-010000-01-01T00:00:00.000Z"),
        cursorOf("+275760-09-13T00:00:00.000Z"),
      ]) {
        const bad = await list(producer.token, { cursor }).expect(400);
        expect(bad.body.code).toBe("VALIDATION_FAILED");
      }
      // The cursor the list hands out still works.
      await list(producer.token, { cursor: page.body.nextCursor }).expect(200);
    });
  });

  describe("list exclusions", () => {
    it("leaves out talent the producer can no longer open, keeps the rows, and shows them again", async () => {
      const producer = await makeProducer();
      const names = [
        "blocker",
        "hidden",
        "deleted",
        "goneHidden",
        "goneAppsOnly",
        "applicant",
        "minor",
        "visible",
      ] as const;
      const t: Record<(typeof names)[number], Talent> = {} as never;
      for (const name of names) {
        t[name] = await makeTalent();
        await save(t[name].talentId, producer.token).expect(200);
        await new Promise((r) => setTimeout(r, 3));
      }
      const roleId = await makeRole(producer.producerId);
      const application = await apply(t.applicant.talentId, roleId);
      const allSaved = [...names].reverse().map((n) => t[n].talentId);
      expect(await listIds(producer.token)).toEqual(allSaved);

      // After the save: a block (through the real endpoint), a moderation
      // hide, a soft delete, two visibility changes without a relation, an
      // applicant going APPLICATIONS_ONLY, and a minor's consent lapsing.
      await request(server)
        .post("/v1/talents/me/block")
        .set("Authorization", `Bearer ${t.blocker.token}`)
        .send({ producerId: producer.producerId })
        .expect(200);
      await updateTalent(t.hidden.talentId, { hiddenAt: new Date() });
      await updateTalent(t.deleted.talentId, { deletedAt: new Date() });
      await updateTalent(t.goneHidden.talentId, { visibility: "HIDDEN" });
      await updateTalent(t.goneAppsOnly.talentId, {
        visibility: "APPLICATIONS_ONLY",
      });
      await updateTalent(t.applicant.talentId, {
        visibility: "APPLICATIONS_ONLY",
      });
      await updateTalent(t.minor.talentId, {
        isMinor: true,
        guardianConsentStatus: "PENDING",
      });

      expect(await listIds(producer.token)).toEqual([
        t.visible.talentId,
        t.applicant.talentId,
      ]);
      // Hidden rows stay saved.
      expect(await savedRowCount(producer.producerId)).toBe(names.length);

      // The applicant withdraws: no relation left, so out too.
      await prisma.application.update({
        where: { id: application.id },
        data: { status: "WITHDRAWN" },
      });
      expect(await listIds(producer.token)).toEqual([t.visible.talentId]);

      // Everything reversible comes back, in the original order, with the
      // original savedAt.
      const before = await prisma.savedTalent.findMany({
        where: { producerId: producer.producerId },
        orderBy: { createdAt: "desc" },
      });
      await request(server)
        .delete(`/v1/talents/me/block/${producer.producerId}`)
        .set("Authorization", `Bearer ${t.blocker.token}`)
        .expect(204);
      await updateTalent(t.hidden.talentId, { hiddenAt: null });
      await updateTalent(t.goneHidden.talentId, { visibility: "PUBLIC" });
      await updateTalent(t.goneAppsOnly.talentId, { visibility: "PUBLIC" });
      await updateTalent(t.minor.talentId, {
        guardianConsentStatus: "APPROVED",
      });
      await prisma.application.update({
        where: { id: application.id },
        data: { status: "SUBMITTED" },
      });

      const res = await list(producer.token, { limit: 50 }).expect(200);
      const back = allSaved.filter((id) => id !== t.deleted.talentId);
      expect(res.body.items.map((i: SavedItem) => i.id)).toEqual(back);
      const savedAtById = new Map(
        before.map((r) => [r.talentId, r.createdAt.toISOString()]),
      );
      for (const item of res.body.items as SavedItem[]) {
        expect(item.savedAt).toBe(savedAtById.get(item.id));
      }
    });

    it("never comes back short while more openable rows follow", async () => {
      const producer = await makeProducer();
      // Newest first: V1, H, H, V2, H, H, H, V3, H (H = left out).
      const plan = ["H", "V3", "H", "H", "H", "V2", "H", "H", "V1"];
      const visible: string[] = [];
      for (let i = 0; i < plan.length; i += 1) {
        const talent = await makeTalent(
          plan[i] === "H" ? { visibility: "HIDDEN" } : {},
        );
        await seedSave(
          producer.producerId,
          talent.talentId,
          new Date(Date.UTC(2026, 11, 1, 12, i)),
        );
        if (plan[i] !== "H") visible.unshift(talent.talentId);
      }
      expect(await allPages(producer.token, 1)).toEqual(
        visible.map((id) => [id]),
      );
      expect(await allPages(producer.token, 2)).toEqual([
        visible.slice(0, 2),
        visible.slice(2),
      ]);
    });

    it("agrees with the profile read for every saved talent, search lock included", async () => {
      const producer = await makeProducer();
      const locked = await makeProducer({ canSearchTalent: false });
      const bystander = await makeProducer();
      const lockedRole = await makeRole(locked.producerId);
      const producerRole = await makeRole(producer.producerId);
      const seed = new Date(Date.UTC(2026, 11, 1, 12));
      const STALE_BOOKINGS = ["ISSUED", "DECLINED", "CANCELLED"] as const;

      const cases: Array<{
        label: string;
        data?: Partial<Prisma.TalentProfileUncheckedCreateInput>;
        visibility?: ProfileVisibility;
        setup?: (talent: Talent) => Promise<unknown>;
      }> = [
        { label: "public" },
        { label: "hidden visibility", visibility: "HIDDEN" },
        { label: "applications only", visibility: "APPLICATIONS_ONLY" },
        {
          label: "applications only, applied to both",
          visibility: "APPLICATIONS_ONLY",
          setup: async (talent) => {
            await apply(talent.talentId, producerRole);
            await apply(talent.talentId, lockedRole);
          },
        },
        {
          label: "public, withdrawn from the locked producer",
          setup: (talent) => apply(talent.talentId, lockedRole, "WITHDRAWN"),
        },
        {
          label: "hidden, withdrawn from both",
          visibility: "HIDDEN",
          setup: async (talent) => {
            await apply(talent.talentId, producerRole, "WITHDRAWN");
            await apply(talent.talentId, lockedRole, "WITHDRAWN");
          },
        },
        {
          label: "hidden, booked by both",
          visibility: "HIDDEN",
          setup: async (talent) => {
            await acceptedBooking(talent.talentId, producer);
            await acceptedBooking(talent.talentId, locked);
          },
        },
        {
          label: "minor, consent approved",
          data: { isMinor: true, guardianConsentStatus: "APPROVED" },
        },
        { label: "minor, no consent", data: { isMinor: true } },
        { label: "moderation hide", data: { hiddenAt: new Date() } },
        { label: "deleted", data: { deletedAt: new Date() } },
        {
          label: "blocked both",
          setup: (talent) =>
            updateTalent(talent.talentId, {
              blockedProducers: [producer.producerId, locked.producerId],
            }),
        },
        // Booking status: only an accepted (or completed) booking counts. A
        // withdrawn application with it, so no other relation shows the row.
        ...(["HIDDEN", "APPLICATIONS_ONLY"] as const).flatMap((visibility) =>
          STALE_BOOKINGS.map((status) => ({
            label: `${visibility}, only a ${status} booking with both`,
            visibility,
            setup: async (talent: Talent) => {
              await booking(talent.talentId, producer, status, "WITHDRAWN");
              await booking(talent.talentId, locked, status, "WITHDRAWN");
            },
          })),
        ),
        // Producer scoping: a relation with the other producer does not count.
        {
          label: "applications only, applied to the locked producer only",
          visibility: "APPLICATIONS_ONLY",
          setup: (talent) => apply(talent.talentId, lockedRole),
        },
        {
          label: "public, applied to the unlocked producer only",
          setup: (talent) => apply(talent.talentId, producerRole),
        },
        {
          label: "hidden, booked by the locked producer only",
          visibility: "HIDDEN",
          setup: (talent) => acceptedBooking(talent.talentId, locked),
        },
        // Block scoping: blocking someone else hides nothing from these two.
        {
          label: "blocked a different producer only",
          setup: async (talent) => {
            await apply(talent.talentId, lockedRole);
            await updateTalent(talent.talentId, {
              blockedProducers: [bystander.producerId],
            });
          },
        },
      ];

      const checked: Array<{ label: string; talentId: string }> = [];
      for (const [i, c] of cases.entries()) {
        const talent = await makeTalent(c.data);
        await c.setup?.(talent);
        if (c.visibility) {
          await updateTalent(talent.talentId, { visibility: c.visibility });
        }
        // Rows put in directly: these states are reached after a save.
        const at = new Date(seed.getTime() + i * 1000);
        await seedSave(producer.producerId, talent.talentId, at);
        await seedSave(locked.producerId, talent.talentId, at);
        checked.push({ label: c.label, talentId: talent.talentId });
      }

      const mismatches: string[] = [];
      const listedBy = new Map<string, Set<string>>();
      for (const [name, viewer] of [
        ["unlocked", producer],
        ["locked", locked],
      ] as const) {
        const listed = new Set(await listIds(viewer.token));
        listedBy.set(name, listed);
        for (const { label, talentId } of checked) {
          const read = await readProfile(talentId, viewer.token);
          if ((read.status === 200) !== listed.has(talentId)) {
            mismatches.push(`${name} / ${label}: read ${read.status}`);
          }
        }
      }
      expect(mismatches).toEqual([]);
      // A block of someone else leaves the row listed for both.
      const blockedOther = checked.find(
        (c) => c.label === "blocked a different producer only",
      )!.talentId;
      expect(listedBy.get("unlocked")!.has(blockedOther)).toBe(true);
      expect(listedBy.get("locked")!.has(blockedOther)).toBe(true);
    });
  });

  // ---------------------------------------------------------------------------
  // TalentPublicView.saved
  // ---------------------------------------------------------------------------

  describe("the saved flag on a profile", () => {
    it("follows the producer's own save on every profile route", async () => {
      const producer = await makeProducer();
      const other = await makeProducer();
      const talent = await makeTalent();
      await updateTalent(talent.talentId, { slug: "talent-saved-flag" });
      const routes = [
        `/v1/public/talents/${talent.talentId}`,
        `/v1/talents/${talent.talentId}`,
        "/v1/public/talents/by-slug/talent-saved-flag",
      ];
      const savedOn = async (token: string) =>
        Promise.all(
          routes.map(async (path) => {
            const res = await request(server)
              .get(path)
              .set("Authorization", `Bearer ${token}`)
              .expect(200);
            expect(res.body).toHaveProperty("saved");
            return res.body.saved as boolean;
          }),
        );

      expect(await savedOn(producer.token)).toEqual([false, false, false]);
      await save(talent.talentId, producer.token).expect(200);
      expect(await savedOn(producer.token)).toEqual([true, true, true]);
      // Another producer's view reads their own (absent) save.
      expect(await savedOn(other.token)).toEqual([false, false, false]);
      await unsave(talent.talentId, producer.token).expect(200);
      expect(await savedOn(producer.token)).toEqual([false, false, false]);
    });

    it("leaves the key out for the owner, other talents, admins and anonymous readers", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent({ slug: "talent-no-saved-key" });
      const otherTalent = await makeTalent();
      const admin = await makeUser("ADMIN");
      await save(talent.talentId, producer.token).expect(200);

      for (const path of [
        `/v1/public/talents/${talent.talentId}`,
        "/v1/public/talents/by-slug/talent-no-saved-key",
        `/v1/talents/${talent.talentId}`,
      ]) {
        for (const [who, token] of [
          ["owner", talent.token],
          ["other talent", otherTalent.token],
          ["admin", admin.token],
          ["anonymous", undefined],
        ] as const) {
          const res = await auth(request(server).get(path), token);
          expect({ path, who, status: res.status }).toEqual({
            path,
            who,
            status: 200,
          });
          expect(res.body).not.toHaveProperty("saved");
        }
      }
      const own = await request(server)
        .get("/v1/talents/me")
        .set("Authorization", `Bearer ${talent.token}`)
        .expect(200);
      expect(own.body).not.toHaveProperty("saved");
    });

    it("skips the saved lookup on the credits drilldown, which gates access as before", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const blocker = await makeTalent({
        blockedProducers: [producer.producerId],
      });
      const credits = (talentId: string) =>
        auth(
          request(server).get(`/v1/public/talents/${talentId}/credits`),
          producer.token,
        );
      const lookups = jest.spyOn(
        ctx.app.get(TalentRepository),
        "isSavedByProducer",
      );

      await credits(talent.talentId).expect(200);
      const refused = await credits(blocker.talentId).expect(404);
      expect(refused.body.code).toBe("TALENT_PROFILE_UNAVAILABLE");
      expect(lookups).not.toHaveBeenCalled();

      // The profile itself still answers `saved`, with one lookup.
      const profile = await readProfile(talent.talentId, producer.token).expect(
        200,
      );
      expect(profile.body.saved).toBe(false);
      expect(lookups).toHaveBeenCalledTimes(1);
    });

    it("tells the talent nothing: no notification is written", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      await save(talent.talentId, producer.token).expect(200);
      await unsave(talent.talentId, producer.token).expect(200);
      await save(talent.talentId, producer.token).expect(200);
      expect(
        await prisma.notification.count({
          where: { userId: { in: [talent.userId, producer.userId] } },
        }),
      ).toBe(0);
    });
  });
});
