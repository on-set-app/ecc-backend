// =============================================================================
// Talent profile phase (B4) — readiness per profile tab, end to end:
//   - POST / PATCH /v1/talents/me stamp sectionsSavedAt for every section the
//     body carries ([] and an unchanged value included), and nothing else;
//   - the stored readyTabs equal the live owner readiness after every write
//     path: profile create / update / categories change, media register,
//     delete, relabel, intro and showreel, external credit add / delete, a
//     booking reaching COMPLETED;
//   - the owner view carries `readiness` and `sectionsSavedAt`; producers and
//     admins get `tabReady` (talent's tabs only), PUBLIC gets none of them;
//     search rows carry `tabReady`;
//   - two PATCHes of different sections at once keep both stamps;
//   - producer search with a tab category lists ready talent first, pages
//     cleanly across the boundary (ties on lastActiveAt included, at every
//     page size), can repeat or miss a talent whose readiness changes
//     mid-scroll (pinned), and answers 400 to a cursor of the other order or
//     a forged one; other searches are unchanged;
//   - with READINESS_MATCH_CAP off (the default) the discover match is not
//     capped (on: profile-readiness-cap.spec); a not-ready talent can still
//     apply and be invited;
//   - the migration's section backfill, and the readyTabs resync script.
// R2 is replaced by spies on R2Service (headObject / deleteObject).
// =============================================================================
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Server } from "node:http";

import type { Prisma } from "@prisma/client";
import request from "supertest";

import { MATCH_TIER_STRONG } from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { R2Service } from "../../src/infra/media/r2.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { encodeCursor } from "../../src/common/pagination/cursor";
import { resyncAllReadyTabs } from "../../src/modules/talent/readiness-resync";
import { TalentService } from "../../src/modules/talent/talent.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

const MIGRATION_SQL = readFileSync(
  join(
    __dirname,
    "../../prisma/migrations/20261219151000_profile_readiness/migration.sql",
  ),
  "utf8",
);

const DAY_MS = 86_400_000;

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

interface TabReadinessBody {
  tab: string;
  ready: boolean;
  done: number;
  total: number;
  items: { key: string; done: boolean }[];
}

interface SearchRowBody {
  id: string;
  tabReady?: Record<string, boolean>;
}

describe("integration — profile readiness (B4)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let tokens: TokenService;
  let server: Server;
  let phoneSeq = 0;
  let keySeq = 0;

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
    // Set per test: the Jest config restores mocks before each one.
    const r2 = R2Service.prototype;
    jest.spyOn(r2, "headObject").mockImplementation((key: string) =>
      Promise.resolve({
        exists: true,
        contentLength: 1024,
        contentType: key.includes("/video/") ? "video/mp4" : "image/jpeg",
      }),
    );
    jest.spyOn(r2, "deleteObject").mockResolvedValue(undefined);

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

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function makeUser(
    role: "TALENT" | "PRODUCER" | "ADMIN",
  ): Promise<Actor> {
    phoneSeq += 1;
    const user = await prisma.user.create({
      data: {
        phone: `+2017${String(phoneSeq).padStart(8, "0")}`,
        role,
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    const token = (await tokens.issuePair({ userId: user.id, role }))
      .accessToken;
    return { userId: user.id, token };
  }

  async function makeTalent(
    data: Partial<Prisma.TalentProfileUncheckedCreateInput> = {},
  ): Promise<TalentActor> {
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
        languages: ["ARABIC"],
        skills: [],
        dialects: [],
        openToTravel: false,
        ...data,
      },
    });
    return { ...user, talentId: talent.id };
  }

  async function makeProducer(): Promise<ProducerActor> {
    const user = await makeUser("PRODUCER");
    const producer = await prisma.producerProfile.create({
      data: {
        userId: user.userId,
        companyName: "Mizan",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified: true,
        canSearchTalent: true,
      },
    });
    return { ...user, producerId: producer.id };
  }

  /** A published project with one open ACTOR role. */
  async function makeRole(
    producerId: string,
    shoot: { start: Date; end: Date } = {
      start: new Date(Date.now() + 20 * DAY_MS),
      end: new Date(Date.now() + 30 * DAY_MS),
    },
  ): Promise<string> {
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
        applyDeadline: new Date(Date.now() + 14 * DAY_MS),
        shootStart: shoot.start,
        shootEnd: shoot.end,
      },
    });
    const role = await prisma.role.create({
      data: {
        projectId: project.id,
        title: "Lead",
        category: "ACTOR",
        categories: ["ACTOR"],
        headcount: 1,
        gender: "FEMALE",
        payStatus: "PAID",
        payAmountEgp: 5000,
        description: "A role.",
      },
    });
    return role.id;
  }

  /** `addToSlot`: B1's flag; without it a DIGITALS replaces the first one. */
  function register(
    t: TalentActor,
    kind: "IMAGE" | "VIDEO",
    shotType?: string,
    addToSlot?: boolean,
  ): Promise<{ id: string; isShowreel: boolean }> {
    keySeq += 1;
    const ext = kind === "VIDEO" ? "mp4" : "jpg";
    return request(server)
      .post("/v1/media")
      .set(auth(t.token))
      .send({
        key: `talent/${t.talentId}/${kind.toLowerCase()}/b4-${keySeq}.${ext}`,
        kind,
        ...(shotType !== undefined && { shotType }),
        ...(addToSlot !== undefined && { addToSlot }),
      })
      .expect(201)
      .then((res) => res.body as { id: string; isShowreel: boolean });
  }

  const patchMe = (t: TalentActor, body: object) =>
    request(server).patch("/v1/talents/me").set(auth(t.token)).send(body);

  async function ownerReadiness(t: TalentActor): Promise<TabReadinessBody[]> {
    const res = await request(server)
      .get("/v1/talents/me")
      .set(auth(t.token))
      .expect(200);
    return res.body.readiness as TabReadinessBody[];
  }

  async function storedTabs(talentId: string): Promise<string[]> {
    const row = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: talentId },
      select: { readyTabs: true },
    });
    return row.readyTabs;
  }

  /**
   * The stored readyTabs equal the live owner readiness; returns the ready
   * tabs so each step can also say what it expects.
   */
  async function expectInStep(t: TalentActor): Promise<string[]> {
    const live = (await ownerReadiness(t))
      .filter((tab) => tab.ready)
      .map((tab) => tab.tab);
    expect(await storedTabs(t.talentId)).toEqual(live);
    return live;
  }

  /** Waits until `n` other sessions are queued on a row lock. */
  async function waitForLockWaiters(n: number): Promise<void> {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const [row] = await prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid()
          AND wait_event_type = 'Lock'`;
      if (row!.n >= n) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error(`fewer than ${n} sessions ever queued on a lock`);
  }

  async function sectionsSavedAt(
    talentId: string,
  ): Promise<Record<string, string>> {
    const row = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: talentId },
      select: { sectionsSavedAt: true },
    });
    return row.sectionsSavedAt as Record<string, string>;
  }

  // ===========================================================================
  describe("sectionsSavedAt", () => {
    it("is stamped on create for each section the body carries, [] included", async () => {
      const user = await makeUser("TALENT");
      const res = await request(server)
        .post("/v1/talents/me")
        .set(auth(user.token))
        .send({
          displayName: "Salma",
          dob: "1998-03-01T00:00:00.000Z",
          gender: "FEMALE",
          governorate: "Cairo",
          categories: ["COMMERCIAL_TALENT"],
          lookChanges: [],
          notOpenTo: ["مايوه"],
        })
        .expect(201);
      expect(Object.keys(res.body.sectionsSavedAt).sort()).toEqual([
        "lookChanges",
        "notOpenTo",
      ]);
      expect(await sectionsSavedAt(res.body.id)).toEqual(
        res.body.sectionsSavedAt,
      );
      const commercial = (res.body.readiness as TabReadinessBody[])[0];
      expect(commercial.items).toEqual([
        { key: "natural_photos", done: false },
        { key: "look_changes", done: true },
        { key: "recent_brands", done: false },
        { key: "not_open_to", done: true },
      ]);
    });

    it("is stamped on PATCH whenever the body carries the key, even [] or an unchanged value", async () => {
      const old = "2026-01-01T00:00:00.000Z";
      const t = await makeTalent({
        categories: ["COMMERCIAL_TALENT"],
        notOpenTo: ["مايوه"],
        sectionsSavedAt: { notOpenTo: old, lookChanges: old },
      });

      // A write without the keys stamps nothing.
      await patchMe(t, { bio: "Hello" }).expect(200);
      expect(await sectionsSavedAt(t.talentId)).toEqual({
        notOpenTo: old,
        lookChanges: old,
      });

      // [] answers "none"; the same list again is an answer too.
      const res = await patchMe(t, {
        recentBrands: [],
        notOpenTo: ["مايوه"],
      }).expect(200);
      const stamps = await sectionsSavedAt(t.talentId);
      expect(stamps.lookChanges).toBe(old);
      expect(stamps.notOpenTo).not.toBe(old);
      expect(stamps.recentBrands).toBe(stamps.notOpenTo);
      expect(Date.now() - Date.parse(stamps.notOpenTo)).toBeLessThan(60_000);
      expect(res.body.sectionsSavedAt).toEqual(stamps);
    });

    it("keeps both stamps when PATCHes of different sections race", async () => {
      const t = await makeTalent({ categories: ["COMMERCIAL_TALENT"] });
      // Forced overlap: hold the talent row until both PATCHes wait on it,
      // so each has read the row before the other's stamp is committed.
      let patches!: Promise<unknown>;
      await prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`
            SELECT "id" FROM "TalentProfile" WHERE "id" = ${t.talentId}
            FOR NO KEY UPDATE`;
          patches = Promise.all([
            patchMe(t, { lookChanges: [] }).expect(200),
            patchMe(t, { notOpenTo: [] }).expect(200),
          ]);
          await waitForLockWaiters(2);
        },
        { timeout: 20_000, maxWait: 5_000 },
      );
      await patches;
      expect(Object.keys(await sectionsSavedAt(t.talentId)).sort()).toEqual([
        "lookChanges",
        "notOpenTo",
      ]);
    });

    it("is never shown to producers or the public", async () => {
      const t = await makeTalent({
        sectionsSavedAt: { lookChanges: "2026-01-01T00:00:00.000Z" },
      });
      const producer = await makeProducer();
      const casting = await request(server)
        .get(`/v1/talents/${t.talentId}`)
        .set(auth(producer.token))
        .expect(200);
      const anonymous = await request(server)
        .get(`/v1/talents/${t.talentId}`)
        .expect(200);
      expect("sectionsSavedAt" in casting.body).toBe(false);
      expect("sectionsSavedAt" in anonymous.body).toBe(false);
    });
  });

  // ===========================================================================
  describe("stored readiness", () => {
    it("matches the live readiness after every write path", async () => {
      // Profile create.
      const user = await makeUser("TALENT");
      const created = await request(server)
        .post("/v1/talents/me")
        .set(auth(user.token))
        .send({
          displayName: "Salma",
          dob: "1995-03-01T00:00:00.000Z",
          gender: "FEMALE",
          governorate: "Cairo",
          categories: ["ACTOR", "COMMERCIAL_TALENT"],
          playingAgeMin: 22,
          playingAgeMax: 30,
          training: [{ title: "Acting workshop", place: "Cairo", year: 2023 }],
          lookChanges: [],
          recentBrands: [],
          notOpenTo: [],
        })
        .expect(201);
      const t: TalentActor = { ...user, talentId: created.body.id };
      expect(await expectInStep(t)).toEqual([]);

      // Media register: the third NATURAL photo readies Commercial.
      const naturals = [
        await register(t, "IMAGE", "NATURAL"),
        await register(t, "IMAGE", "NATURAL"),
      ];
      expect(await expectInStep(t)).toEqual([]);
      naturals.push(await register(t, "IMAGE", "NATURAL"));
      expect(await expectInStep(t)).toEqual(["COMMERCIAL"]);

      // Media delete.
      await request(server)
        .delete(`/v1/media/${naturals[0].id}`)
        .set(auth(t.token))
        .expect(204);
      expect(await expectInStep(t)).toEqual([]);
      naturals[0] = await register(t, "IMAGE", "NATURAL");
      expect(await expectInStep(t)).toEqual(["COMMERCIAL"]);

      // Media relabel, both ways.
      await request(server)
        .patch(`/v1/media/${naturals[1].id}`)
        .set(auth(t.token))
        .send({ shotType: "OTHER" })
        .expect(200);
      expect(await expectInStep(t)).toEqual([]);
      await request(server)
        .patch(`/v1/media/${naturals[1].id}`)
        .set(auth(t.token))
        .send({ shotType: "NATURAL" })
        .expect(200);
      expect(await expectInStep(t)).toEqual(["COMMERCIAL"]);

      // The first plain video becomes the showreel; Acting still lacks a credit.
      const reel = await register(t, "VIDEO");
      expect(reel.isShowreel).toBe(true);
      expect(await expectInStep(t)).toEqual(["COMMERCIAL"]);

      // External credit add / delete.
      const credit = await request(server)
        .post("/v1/talents/me/external-credits")
        .set(auth(t.token))
        .send({ title: "Nile Bank ad" })
        .expect(201);
      expect(await expectInStep(t)).toEqual(["ACTING", "COMMERCIAL"]);
      await request(server)
        .delete(`/v1/talents/me/external-credits/${credit.body.id}`)
        .set(auth(t.token))
        .expect(204);
      expect(await expectInStep(t)).toEqual(["COMMERCIAL"]);

      // A booking reaching COMPLETED is an On-Set credit.
      const producer = await makeProducer();
      const roleId = await makeRole(producer.producerId, {
        start: new Date("2025-03-01T00:00:00.000Z"),
        end: new Date("2025-03-03T00:00:00.000Z"),
      });
      const app = await prisma.application.create({
        data: {
          roleId,
          talentId: t.talentId,
          status: "BOOKED",
          selectedMediaIds: [],
        },
      });
      const booking = await prisma.booking.create({
        data: {
          applicationId: app.id,
          roleId,
          talentId: t.talentId,
          producerId: producer.producerId,
          status: "ACCEPTED",
          agreedPayStatus: "PAID",
          agreedPayAmountEgp: 5000,
          acceptedAt: new Date(),
        },
      });
      await prisma.thread.create({
        data: {
          applicationId: app.id,
          talentId: t.talentId,
          producerId: producer.producerId,
          conversationStatus: "CONFIRMED",
        },
      });
      await request(server)
        .post(`/v1/bookings/${booking.id}/complete`)
        .set(auth(producer.token))
        .send({})
        .expect(200);
      expect(await expectInStep(t)).toEqual(["ACTING", "COMMERCIAL"]);

      // Intro: making the showreel the intro clears its showreel flag.
      await request(server)
        .post(`/v1/media/${reel.id}/intro`)
        .set(auth(t.token))
        .expect(200);
      expect(await expectInStep(t)).toEqual(["COMMERCIAL"]);
      // Showreel: setting it again (clears the intro flag).
      await request(server)
        .post(`/v1/media/${reel.id}/showreel`)
        .set(auth(t.token))
        .expect(204);
      expect(await expectInStep(t)).toEqual(["ACTING", "COMMERCIAL"]);

      // Profile update: Modeling opens with a kind, then fills in.
      await patchMe(t, {
        categories: ["ACTOR", "COMMERCIAL_TALENT", "FASHION_MODEL"],
        clothingSize: "M",
        shoeSizeEu: 39,
        chestCm: 88,
        waistCm: 66,
        hipsCm: 94,
      }).expect(200);
      expect(await expectInStep(t)).toEqual(["ACTING", "COMMERCIAL"]);
      for (let i = 0; i < 3; i += 1) {
        await register(t, "IMAGE", "DIGITALS", true);
      }
      expect(await expectInStep(t)).toEqual(["ACTING", "COMMERCIAL"]);
      await register(t, "IMAGE", "DIGITALS", true);
      expect(await expectInStep(t)).toEqual([
        "ACTING",
        "COMMERCIAL",
        "MODELING",
      ]);
      await patchMe(t, { hipsCm: null }).expect(200);
      expect(await expectInStep(t)).toEqual(["ACTING", "COMMERCIAL"]);
      await patchMe(t, { hipsCm: 94 }).expect(200);

      // Categories change: dropping a type drops its tab.
      await patchMe(t, { categories: ["ACTOR", "FASHION_MODEL"] }).expect(200);
      expect(await expectInStep(t)).toEqual(["ACTING", "MODELING"]);
    });

    it("keeps Acting ready when the showreel is deleted and another video takes over", async () => {
      const t = await makeTalent({
        playingAgeMin: 22,
        playingAgeMax: 30,
        training: [{ title: "Acting workshop", place: "Cairo", year: 2023 }],
      });
      await request(server)
        .post("/v1/talents/me/external-credits")
        .set(auth(t.token))
        .send({ title: "Nile Bank ad" })
        .expect(201);
      const reel = await register(t, "VIDEO");
      const second = await register(t, "VIDEO");
      expect([reel.isShowreel, second.isShowreel]).toEqual([true, false]);
      expect(await expectInStep(t)).toEqual(["ACTING"]);

      // The delete promotes the other video and reads readiness after that,
      // in its own transaction. The completeness recompute that follows the
      // commit re-syncs too, so it is held off here to see the delete's own.
      const recompute = jest
        .spyOn(ctx.app.get(TalentService), "recomputeCompletenessForTalent")
        .mockResolvedValue(undefined as never);
      await request(server)
        .delete(`/v1/media/${reel.id}`)
        .set(auth(t.token))
        .expect(204);
      const promoted = await prisma.mediaAsset.findUniqueOrThrow({
        where: { id: second.id },
        select: { isShowreel: true },
      });
      expect(promoted.isShowreel).toBe(true);
      expect(recompute).toHaveBeenCalledTimes(1);
      expect(await expectInStep(t)).toEqual(["ACTING"]);

      // No video left: no showreel.
      await request(server)
        .delete(`/v1/media/${second.id}`)
        .set(auth(t.token))
        .expect(204);
      expect(await expectInStep(t)).toEqual([]);
    });
  });

  // ===========================================================================
  describe("with B1's slot and null rules", () => {
    const digitalsItem = async (t: TalentActor): Promise<boolean> => {
      const modeling = (await ownerReadiness(t)).find(
        (tab) => tab.tab === "MODELING",
      );
      return (
        modeling?.items.find((item) => item.key === "digitals")?.done ?? false
      );
    };

    const modelReadyBesidesDigitals = () =>
      makeTalent({
        categories: ["FASHION_MODEL"],
        clothingSize: "M",
        shoeSizeEu: 39,
        chestCm: 88,
        waistCm: 66,
        hipsCm: 94,
      });

    it("3 digitals plus an addToSlot add makes the digitals item done", async () => {
      const t = await modelReadyBesidesDigitals();
      for (let i = 0; i < 3; i += 1) {
        await register(t, "IMAGE", "DIGITALS", true);
      }
      expect(await digitalsItem(t)).toBe(false);
      expect(await expectInStep(t)).toEqual([]);

      // An old-style register at 3 replaces the first: still 3.
      await register(t, "IMAGE", "DIGITALS");
      expect(await digitalsItem(t)).toBe(false);
      expect(await expectInStep(t)).toEqual([]);

      await register(t, "IMAGE", "DIGITALS", true);
      expect(await digitalsItem(t)).toBe(true);
      expect(await expectInStep(t)).toEqual(["MODELING"]);
    });

    it("an old-style DIGITALS register with 4 digitals leaves Modeling as it was", async () => {
      const t = await modelReadyBesidesDigitals();
      for (let i = 0; i < 4; i += 1) {
        await register(t, "IMAGE", "DIGITALS", true);
      }
      expect(await expectInStep(t)).toEqual(["MODELING"]);
      const before = await ownerReadiness(t);

      await register(t, "IMAGE", "DIGITALS");
      expect(
        await prisma.mediaAsset.count({
          where: {
            talentId: t.talentId,
            shotType: "DIGITALS",
            deletedAt: null,
          },
        }),
      ).toBe(4);
      expect(await ownerReadiness(t)).toEqual(before);
      expect(await expectInStep(t)).toEqual(["MODELING"]);
    });

    it("a null write to recentBrands / notOpenTo stamps the sections and counts as saved", async () => {
      const t = await makeTalent({ categories: ["COMMERCIAL_TALENT"] });
      const res = await patchMe(t, {
        recentBrands: null,
        notOpenTo: null,
      }).expect(200);
      expect(Object.keys(res.body.sectionsSavedAt).sort()).toEqual([
        "notOpenTo",
        "recentBrands",
      ]);
      expect(res.body.recentBrands).toEqual([]);
      expect(res.body.notOpenTo).toEqual([]);
      const items = (res.body.readiness as TabReadinessBody[])[0].items;
      expect(items).toContainEqual({ key: "recent_brands", done: true });
      expect(items).toContainEqual({ key: "not_open_to", done: true });
    });

    it("stamps recentBrands when every entry sent is out of the window and dropped", async () => {
      const t = await makeTalent({ categories: ["COMMERCIAL_TALENT"] });
      const old = new Date();
      old.setUTCDate(1);
      old.setUTCMonth(old.getUTCMonth() - 15);
      const month = old.toISOString().slice(0, 7);

      const res = await patchMe(t, {
        recentBrands: [{ category: "TELECOM", month, brand: "Nile" }],
      }).expect(200);
      const row = await prisma.talentProfile.findUniqueOrThrow({
        where: { id: t.talentId },
        select: { recentBrands: true },
      });
      expect(row.recentBrands).toEqual([]);
      expect(Object.keys(res.body.sectionsSavedAt)).toEqual(["recentBrands"]);
      // Readiness reads the stamp, never the list: saved with no entries.
      const items = (res.body.readiness as TabReadinessBody[])[0].items;
      expect(items).toContainEqual({ key: "recent_brands", done: true });
    });
  });

  // ===========================================================================
  describe("views", () => {
    it("gives the owner live readiness for their tabs, in tab order", async () => {
      const t = await makeTalent({
        categories: ["FASHION_MODEL", "ACTOR"],
        playingAgeMin: 20,
        playingAgeMax: 28,
      });
      const res = await request(server)
        .get("/v1/talents/me")
        .set(auth(t.token))
        .expect(200);
      expect(res.body.readiness).toEqual([
        {
          tab: "ACTING",
          ready: false,
          done: 1,
          total: 4,
          items: [
            { key: "playing_age", done: true },
            { key: "showreel", done: false },
            { key: "credit", done: false },
            { key: "training", done: false },
          ],
        },
        {
          tab: "MODELING",
          ready: false,
          done: 1,
          total: 4,
          items: [
            { key: "model_kind", done: true },
            { key: "sizes", done: false },
            { key: "digitals", done: false },
            { key: "measurements", done: false },
          ],
        },
      ]);
      expect(res.body.sectionsSavedAt).toEqual({});
      expect("tabReady" in res.body).toBe(false);
    });

    it("gives producers and admins tabReady from the stored readiness, and the public none", async () => {
      const t = await makeTalent({
        categories: ["ACTOR", "COMMERCIAL_TALENT"],
        readyTabs: ["COMMERCIAL"],
      });
      const producer = await makeProducer();
      const admin = await makeUser("ADMIN");

      const casting = await request(server)
        .get(`/v1/talents/${t.talentId}`)
        .set(auth(producer.token))
        .expect(200);
      expect(casting.body.tabReady).toEqual({
        ACTING: false,
        COMMERCIAL: true,
      });
      expect("readiness" in casting.body).toBe(false);

      const asAdmin = await request(server)
        .get(`/v1/talents/${t.talentId}`)
        .set(auth(admin.token))
        .expect(200);
      expect(asAdmin.body.tabReady).toEqual({
        ACTING: false,
        COMMERCIAL: true,
      });

      const anonymous = await request(server)
        .get(`/v1/talents/${t.talentId}`)
        .expect(200);
      for (const key of ["tabReady", "readiness", "sectionsSavedAt"]) {
        expect(key in anonymous.body).toBe(false);
      }

      // The public profile read (and by slug) answers the same way.
      const publicCasting = await request(server)
        .get(`/v1/public/talents/${t.talentId}`)
        .set(auth(producer.token))
        .expect(200);
      expect(publicCasting.body.tabReady).toEqual({
        ACTING: false,
        COMMERCIAL: true,
      });
      const publicAnonymous = await request(server)
        .get(`/v1/public/talents/${t.talentId}`)
        .expect(200);
      expect("tabReady" in publicAnonymous.body).toBe(false);
      const publicOwner = await request(server)
        .get(`/v1/public/talents/${t.talentId}`)
        .set(auth(t.token))
        .expect(200);
      expect("tabReady" in publicOwner.body).toBe(false);
      expect(publicOwner.body.readiness).toHaveLength(2);

      const otherTalent = await makeTalent();
      const asTalent = await request(server)
        .get(`/v1/talents/${t.talentId}`)
        .set(auth(otherTalent.token))
        .expect(200);
      expect("tabReady" in asTalent.body).toBe(false);
    });

    it("puts tabReady on search rows, a key per tab of the talent only", async () => {
      const producer = await makeProducer();
      const actor = await makeTalent({ readyTabs: ["ACTING"] });
      const creator = await makeTalent({ categories: ["CONTENT_CREATOR"] });
      const res = await request(server)
        .get("/v1/talents?limit=50")
        .set(auth(producer.token))
        .expect(200);
      const rows = new Map(
        (res.body.items as SearchRowBody[]).map((row) => [row.id, row]),
      );
      expect(rows.get(actor.talentId)?.tabReady).toEqual({ ACTING: true });
      expect(rows.get(creator.talentId)?.tabReady).toEqual({});
    });
  });

  // ===========================================================================
  describe("producer search order", () => {
    /**
     * Five ACTOR talents, newest first: A, B (ready), C, D (ready), E.
     * Ready first: B, D, then A, C, E.
     */
    async function fiveActors() {
      const now = Date.now();
      const names = ["A", "B", "C", "D", "E"] as const;
      const ids: Record<string, string> = {};
      for (const [i, name] of names.entries()) {
        const t = await makeTalent({
          displayName: `Actor ${name}`,
          categories: ["ACTOR", "CONTENT_CREATOR"],
          lastActiveAt: new Date(now - (i + 1) * 60_000),
          readyTabs: name === "B" || name === "D" ? ["ACTING"] : [],
        });
        ids[t.talentId] = name;
      }
      return ids;
    }

    async function pages(
      token: string,
      query: string,
      ids: Record<string, string>,
    ): Promise<string[][]> {
      const out: string[][] = [];
      let cursor: string | null = null;
      do {
        const url: string =
          `/v1/talents?${query}` +
          (cursor ? `&cursor=${encodeURIComponent(cursor)}` : "");
        const res = await request(server).get(url).set(auth(token)).expect(200);
        out.push(
          (res.body.items as SearchRowBody[]).map((row) => ids[row.id] ?? "?"),
        );
        cursor = res.body.nextCursor as string | null;
      } while (cursor && out.length < 10);
      return out;
    }

    it("lists ready talent first and pages across the boundary at a page edge", async () => {
      const producer = await makeProducer();
      const ids = await fiveActors();
      expect(
        await pages(producer.token, "category=ACTOR&limit=2", ids),
      ).toEqual([["B", "D"], ["A", "C"], ["E"]]);
    });

    it("pages across the boundary inside a page", async () => {
      const producer = await makeProducer();
      const ids = await fiveActors();
      expect(
        await pages(producer.token, "category=ACTOR&limit=3", ids),
      ).toEqual([
        ["B", "D", "A"],
        ["C", "E"],
      ]);
      expect(
        await pages(producer.token, "category=ACTOR&limit=1", ids),
      ).toEqual([["B"], ["D"], ["A"], ["C"], ["E"]]);
    });

    it("keeps the usual order without a category, or with one that opens no tab", async () => {
      const producer = await makeProducer();
      const ids = await fiveActors();
      expect(await pages(producer.token, "limit=2", ids)).toEqual([
        ["A", "B"],
        ["C", "D"],
        ["E"],
      ]);
      expect(
        await pages(producer.token, "category=CONTENT_CREATOR&limit=2", ids),
      ).toEqual([["A", "B"], ["C", "D"], ["E"]]);
    });

    it("answers 400 to a cursor minted for the other order, never 500", async () => {
      const producer = await makeProducer();
      await fiveActors();
      const plain = await request(server)
        .get("/v1/talents?limit=2")
        .set(auth(producer.token))
        .expect(200);
      const readyFirst = await request(server)
        .get("/v1/talents?category=ACTOR&limit=2")
        .set(auth(producer.token))
        .expect(200);

      const oldUnderTab = await request(server)
        .get(
          `/v1/talents?category=ACTOR&limit=2&cursor=${encodeURIComponent(
            plain.body.nextCursor as string,
          )}`,
        )
        .set(auth(producer.token))
        .expect(400);
      expect(oldUnderTab.body.code).toBe("VALIDATION_FAILED");

      const tabUnderPlain = await request(server)
        .get(
          `/v1/talents?limit=2&cursor=${encodeURIComponent(
            readyFirst.body.nextCursor as string,
          )}`,
        )
        .set(auth(producer.token))
        .expect(400);
      expect(tabUnderPlain.body.code).toBe("VALIDATION_FAILED");
    });

    it("answers 400 to a forged cursor before any query runs, never 500", async () => {
      const producer = await makeProducer();
      const [id] = Object.keys(await fiveActors());
      const position = {
        id,
        sortValue: "2026-01-01T00:00:00.000Z",
        readyTab: "ACTING",
        ready: true,
      };
      const forged = [
        { ...position, sortValue: "+010000-01-01T00:00:00.000Z" },
        { ...position, sortValue: "-000001-01-01T00:00:00.000Z" },
        { ...position, sortValue: "0000-01-01T00:00:00.000Z" },
        { ...position, sortValue: "99999" },
        { ...position, sortValue: "2026-02-30T00:00:00.000Z" },
        { ...position, id: "a\u0000b" },
      ];
      for (const payload of forged) {
        const res = await request(server)
          .get(`/v1/talents?category=ACTOR&cursor=${encodeCursor(payload)}`)
          .set(auth(producer.token));
        expect({ payload, status: res.status, code: res.body.code }).toEqual({
          payload,
          status: 400,
          code: "VALIDATION_FAILED",
        });
      }
      const plainNul = await request(server)
        .get(`/v1/talents?cursor=${encodeCursor({ id: "a\u0000b" })}`)
        .set(auth(producer.token))
        .expect(400);
      expect(plainNul.body.code).toBe("VALIDATION_FAILED");

      // The last year toISOString writes in four digits still pages.
      await request(server)
        .get(
          `/v1/talents?category=ACTOR&cursor=${encodeCursor({
            ...position,
            sortValue: "9999-12-31T23:59:59.999Z",
          })}`,
        )
        .set(auth(producer.token))
        .expect(200);
    });

    it("pages ties on lastActiveAt in and across groups at every page size", async () => {
      const producer = await makeProducer();
      const base = Date.now();
      const times = [1, 1, 1, 2, 2, 3, 3, 3].map((s) => base - s * 1000);
      const ready = [true, false, true, false, true, true, false, false];
      for (const [i, at] of times.entries()) {
        await makeTalent({
          lastActiveAt: new Date(at),
          readyTabs: ready[i] ? ["ACTING"] : [],
        });
      }
      // The database's own order (its id collation), ready group first.
      const rows = await prisma.talentProfile.findMany({
        orderBy: [{ lastActiveAt: "desc" }, { id: "desc" }],
        select: { id: true, readyTabs: true },
      });
      const expected = [
        ...rows.filter((r) => r.readyTabs.includes("ACTING")),
        ...rows.filter((r) => !r.readyTabs.includes("ACTING")),
      ].map((r) => r.id);
      const names = Object.fromEntries(expected.map((id) => [id, id]));

      for (let limit = 1; limit <= 9; limit += 1) {
        const served = (
          await pages(producer.token, `category=ACTOR&limit=${limit}`, names)
        ).flat();
        expect({ limit, served }).toEqual({ limit, served: expected });
      }
    });

    /**
     * A (newest), B (ready), C, D (ready), one per page. After page one
     * (B), `flip` changes one talent's readiness; returns every page served.
     */
    async function scrollWithFlip(
      flip: (named: Record<string, string>) => Promise<unknown>,
    ): Promise<string[][]> {
      const producer = await makeProducer();
      const base = Date.now();
      const ids: Record<string, string> = {};
      const named: Record<string, string> = {};
      for (const [i, name] of ["A", "B", "C", "D"].entries()) {
        const t = await makeTalent({
          lastActiveAt: new Date(base - (i + 1) * 1000),
          readyTabs: name === "B" || name === "D" ? ["ACTING"] : [],
        });
        ids[t.talentId] = name;
        named[name] = t.talentId;
      }
      const served: string[][] = [];
      let cursor: string | null = null;
      do {
        const res = await request(server)
          .get(
            "/v1/talents?category=ACTOR&limit=1" +
              (cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""),
          )
          .set(auth(producer.token))
          .expect(200);
        served.push(
          (res.body.items as SearchRowBody[]).map((row) => ids[row.id] ?? "?"),
        );
        if (served.length === 1) await flip(named);
        cursor = res.body.nextCursor as string | null;
      } while (cursor && served.length < 10);
      return served;
    }

    const setReadyTabs = (id: string | undefined, readyTabs: "ACTING"[]) =>
      prisma.talentProfile.update({ where: { id }, data: { readyTabs } });

    it("can repeat a talent whose readiness changes mid-scroll", async () => {
      // B, served as ready, stops being ready: it comes again in the
      // not-ready group (clients dedupe rows by id).
      expect(await scrollWithFlip((n) => setReadyTabs(n.B, []))).toEqual([
        ["B"],
        ["D"],
        ["A"],
        ["B"],
        ["C"],
      ]);
    });

    it("can miss a talent whose readiness changes mid-scroll", async () => {
      // A, not yet served, becomes ready after the scroll passed its place
      // in the ready group, and has left the not-ready group: never served.
      expect(
        await scrollWithFlip((n) => setReadyTabs(n.A, ["ACTING"])),
      ).toEqual([["B"], ["D"], ["C"]]);
    });
  });

  // ===========================================================================
  describe("effects", () => {
    it("leaves a not-ready talent's discover match uncapped while READINESS_MATCH_CAP is off", async () => {
      const producer = await makeProducer();
      const roleId = await makeRole(producer.producerId);
      const t = await makeTalent();
      expect(await storedTabs(t.talentId)).toEqual([]);

      const res = await request(server)
        .get(`/v1/discover/roles/${roleId}`)
        .set(auth(t.token))
        .expect(200);
      expect(res.body.matchPct as number).toBeGreaterThanOrEqual(
        MATCH_TIER_STRONG,
      );
    });

    it("never blocks applying or inviting a not-ready talent", async () => {
      const producer = await makeProducer();
      const t = await makeTalent();
      expect(await storedTabs(t.talentId)).toEqual([]);

      const appliedRole = await makeRole(producer.producerId);
      await request(server)
        .post(`/v1/roles/${appliedRole}/applications`)
        .set(auth(t.token))
        .send({})
        .expect(201);

      const invitedRole = await makeRole(producer.producerId);
      await request(server)
        .post("/v1/invitations")
        .set(auth(producer.token))
        .send({ roleId: invitedRole, talentId: t.talentId })
        .expect(201);
    });
  });

  // ===========================================================================
  describe("migration backfill", () => {
    it("stamps each non-empty section with updatedAt, and nothing else", async () => {
      const updatedAt = new Date("2026-10-05T08:30:15.123Z");
      const withLooks = await makeTalent({ lookChanges: ["شعر قصير"] });
      const withBrands = await makeTalent({
        recentBrands: [
          { category: "TELECOM", month: "2026-09", brand: "Nile" },
        ],
      });
      const withNotOpen = await makeTalent({ notOpenTo: ["مايوه"] });
      const withAll = await makeTalent({
        lookChanges: ["شعر قصير"],
        recentBrands: [
          { category: "TELECOM", month: "2026-09", brand: "Nile" },
        ],
        notOpenTo: ["مايوه"],
      });
      const without = await makeTalent({ recentBrands: [] });
      await prisma.$executeRaw`UPDATE "TalentProfile" SET "sectionsSavedAt" = '{}'::jsonb, "updatedAt" = ${updatedAt}`;

      const backfill = MIGRATION_SQL.split(";")
        .map((statement) =>
          statement
            .split("\n")
            .filter((line) => !line.trim().startsWith("--"))
            .join("\n")
            .trim(),
        )
        .find((statement) =>
          /^UPDATE "TalentProfile"\s+SET "sectionsSavedAt"/.test(statement),
        );
      expect(backfill).toBeDefined();
      await prisma.$executeRawUnsafe(backfill as string);

      const at = updatedAt.toISOString();
      expect(await sectionsSavedAt(withLooks.talentId)).toEqual({
        lookChanges: at,
      });
      expect(await sectionsSavedAt(withBrands.talentId)).toEqual({
        recentBrands: at,
      });
      expect(await sectionsSavedAt(withNotOpen.talentId)).toEqual({
        notOpenTo: at,
      });
      expect(await sectionsSavedAt(withAll.talentId)).toEqual({
        lookChanges: at,
        recentBrands: at,
        notOpenTo: at,
      });
      expect(await sectionsSavedAt(without.talentId)).toEqual({});
    });
  });

  // ===========================================================================
  describe("readyTabs resync (pnpm data:resync-ready-tabs)", () => {
    it("brings every talent's readyTabs in step with its inputs, once", async () => {
      // B1 data entered before B4: inputs complete, readyTabs never computed.
      const saved = "2026-11-01T00:00:00.000Z";
      const commercial = await makeTalent({
        categories: ["COMMERCIAL_TALENT", "ACTOR"],
        sectionsSavedAt: {
          lookChanges: saved,
          recentBrands: saved,
          notOpenTo: saved,
        },
      });
      for (let i = 0; i < 3; i += 1) {
        await register(commercial, "IMAGE", "NATURAL");
      }
      const model = await makeTalent({
        categories: ["FASHION_MODEL"],
        clothingSize: "M",
        shoeSizeEu: 39,
        chestCm: 88,
        waistCm: 66,
        hipsCm: 94,
      });
      for (let i = 0; i < 4; i += 1) {
        await register(model, "IMAGE", "DIGITALS", true);
      }
      const stale = await makeTalent();
      const unready = await makeTalent();
      await prisma.$executeRaw`UPDATE "TalentProfile" SET "readyTabs" = '{}'`;
      await prisma.talentProfile.update({
        where: { id: stale.talentId },
        data: { readyTabs: ["ACTING"] },
      });

      const dry = await resyncAllReadyTabs(prisma, {
        dryRun: true,
        batchSize: 2,
      });
      expect(dry).toEqual({ scanned: 4, changed: 3 });
      expect(await storedTabs(commercial.talentId)).toEqual([]);

      const run = await resyncAllReadyTabs(prisma, { batchSize: 2 });
      expect(run).toEqual({ scanned: 4, changed: 3 });
      expect(await expectInStep(commercial)).toEqual(["COMMERCIAL"]);
      expect(await expectInStep(model)).toEqual(["MODELING"]);
      expect(await expectInStep(stale)).toEqual([]);
      expect(await expectInStep(unready)).toEqual([]);

      expect(await resyncAllReadyTabs(prisma, { batchSize: 2 })).toEqual({
        scanned: 4,
        changed: 0,
      });
    });
  });
});
