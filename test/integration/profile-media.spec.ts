// =============================================================================
// Talent profile phase (B1) — the media endpoints end to end:
//   - POST / DELETE /v1/media/:id/intro: set, clear, move; a video is the
//     intro or the showreel, never both; register with isIntro never makes
//     the intro the showreel; concurrent designations leave one intro;
//   - counted slots: DIGITALS (with addToSlot) holds 4, NATURAL holds 6,
//     the next add is 409 MEDIA_SLOT_FULL {shotType, max} (presign and
//     register, also under concurrency); DIGITALS without addToSlot (every
//     build before B1) replaces the first digital and keeps the cap
//     exemption;
//   - a target deleted before the flag transaction, or after its re-read,
//     leaves the old intro / showreel in place; a delete takes the talent
//     lock, so it queues behind a flag move and self-heals the showreel from
//     the row as read under that lock; of two concurrent deletes one wins,
//     both answer 204, and only the winner removes the R2 objects;
//   - PATCH /v1/media/:id relabels a photo (shotType / capturedAt), never
//     deletes anything, refuses a full slot and a VIDEO;
//   - auth: unauthenticated 401, producers 403, another talent's asset 403
//     MEDIA_NOT_OWNED, a missing asset 404.
// R2 is replaced by spies on R2Service (headObject / deleteObject).
// =============================================================================
import request from "supertest";
import type { Server } from "node:http";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { R2Service } from "../../src/infra/media/r2.service";
import { MediaRepository } from "../../src/modules/media/media.repository";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

interface TalentActor {
  readonly talentId: string;
  readonly token: string;
}

interface RegisterOptions {
  readonly kind?: "IMAGE" | "VIDEO";
  readonly shotType?: string;
  readonly isIntro?: boolean;
  readonly addToSlot?: boolean;
}

describe("integration — talent profile media (B1)", () => {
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
    // R2Service is provided by more than one module, so spy on the prototype
    // to reach every instance.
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

  function nextPhone(): string {
    phoneSeq += 1;
    return `+2016${String(phoneSeq).padStart(8, "0")}`;
  }

  async function makeUser(role: "TALENT" | "PRODUCER") {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        role,
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    const token = (await tokens.issuePair({ userId: user.id, role }))
      .accessToken;
    return { userId: user.id, token };
  }

  async function makeTalent(): Promise<TalentActor> {
    const { userId, token } = await makeUser("TALENT");
    const talent = await prisma.talentProfile.create({
      data: {
        userId,
        displayName: `Talent ${phoneSeq}`,
        slug: `b1-media-${phoneSeq}`,
        dob: new Date("1995-06-15T00:00:00.000Z"),
        gender: "FEMALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["MODEL"],
        languages: ["ARABIC"],
        skills: [],
        dialects: [],
        openToTravel: false,
      },
    });
    return { talentId: talent.id, token };
  }

  async function makeProducer(): Promise<string> {
    const { userId, token } = await makeUser("PRODUCER");
    await prisma.producerProfile.create({
      data: {
        userId,
        companyName: "Mizan",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified: true,
        canSearchTalent: true,
      },
    });
    return token;
  }

  function registerReq(t: TalentActor, opts: RegisterOptions = {}) {
    const kind = opts.kind ?? "IMAGE";
    keySeq += 1;
    const ext = kind === "VIDEO" ? "mp4" : "jpg";
    const body: Record<string, unknown> = {
      key: `talent/${t.talentId}/${kind.toLowerCase()}/b1-${keySeq}.${ext}`,
      kind,
    };
    if (opts.shotType !== undefined) body.shotType = opts.shotType;
    if (opts.isIntro !== undefined) body.isIntro = opts.isIntro;
    if (opts.addToSlot !== undefined) body.addToSlot = opts.addToSlot;
    return request(server)
      .post("/v1/media")
      .set("Authorization", `Bearer ${t.token}`)
      .send(body);
  }

  async function register(
    t: TalentActor,
    opts: RegisterOptions = {},
  ): Promise<{ id: string; isIntro: boolean; isShowreel: boolean }> {
    const res = await registerReq(t, opts).expect(201);
    return res.body as { id: string; isIntro: boolean; isShowreel: boolean };
  }

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const setIntro = (token: string, id: string) =>
    request(server).post(`/v1/media/${id}/intro`).set(auth(token));
  const clearIntro = (token: string, id: string) =>
    request(server).delete(`/v1/media/${id}/intro`).set(auth(token));
  const setShowreel = (token: string, id: string) =>
    request(server).post(`/v1/media/${id}/showreel`).set(auth(token));
  const relabel = (token: string, id: string, body: object) =>
    request(server).patch(`/v1/media/${id}`).set(auth(token)).send(body);

  async function flags(talentId: string) {
    const rows = await prisma.mediaAsset.findMany({
      where: { talentId, deletedAt: null },
      select: { id: true, isIntro: true, isShowreel: true },
    });
    return {
      intro: rows.filter((r) => r.isIntro).map((r) => r.id),
      showreel: rows.filter((r) => r.isShowreel).map((r) => r.id),
    };
  }

  const activeCount = (talentId: string, shotType?: string) =>
    prisma.mediaAsset.count({
      where: {
        talentId,
        deletedAt: null,
        ...(shotType ? { shotType: shotType as never } : {}),
      },
    });

  // ===========================================================================
  describe("intro", () => {
    it("register with isIntro sets the intro and never auto-designates it as the showreel", async () => {
      const t = await makeTalent();
      const intro = await register(t, { kind: "VIDEO", isIntro: true });
      expect(intro).toMatchObject({ isIntro: true, isShowreel: false });
      expect(await flags(t.talentId)).toEqual({
        intro: [intro.id],
        showreel: [],
      });

      // The next plain video becomes the showreel (the intro is skipped).
      const reel = await register(t, { kind: "VIDEO" });
      expect(reel).toMatchObject({ isIntro: false, isShowreel: true });
      expect(await flags(t.talentId)).toEqual({
        intro: [intro.id],
        showreel: [reel.id],
      });
    });

    it("refuses isIntro on an IMAGE register with 400", async () => {
      const t = await makeTalent();
      const res = await registerReq(t, { isIntro: true }).expect(400);
      expect(res.body.code).toBe("VALIDATION_FAILED");
      expect(await activeCount(t.talentId)).toBe(0);
    });

    it("POST sets, moves and DELETE clears the intro", async () => {
      const t = await makeTalent();
      const reel = await register(t, { kind: "VIDEO" });
      const a = await register(t, { kind: "VIDEO" });
      const b = await register(t, { kind: "VIDEO" });

      const set = await setIntro(t.token, a.id).expect(200);
      expect(set.body).toMatchObject({
        id: a.id,
        isIntro: true,
        isShowreel: false,
      });
      expect(await flags(t.talentId)).toEqual({
        intro: [a.id],
        showreel: [reel.id],
      });

      // Moving the intro clears the previous one.
      await setIntro(t.token, b.id).expect(200);
      expect(await flags(t.talentId)).toEqual({
        intro: [b.id],
        showreel: [reel.id],
      });

      // Setting it again is a no-op.
      await setIntro(t.token, b.id).expect(200);
      expect(await flags(t.talentId)).toEqual({
        intro: [b.id],
        showreel: [reel.id],
      });

      const cleared = await clearIntro(t.token, b.id).expect(200);
      expect(cleared.body).toMatchObject({ id: b.id, isIntro: false });
      expect(await flags(t.talentId)).toEqual({
        intro: [],
        showreel: [reel.id],
      });

      // Idempotent, and fine on a video that never was the intro.
      await clearIntro(t.token, b.id).expect(200);
      await clearIntro(t.token, a.id).expect(200);
    });

    it("GET /v1/media and the owner view carry isIntro", async () => {
      const t = await makeTalent();
      const v = await register(t, { kind: "VIDEO", isIntro: true });
      const list = await request(server)
        .get("/v1/media")
        .set(auth(t.token))
        .expect(200);
      expect(list.body).toEqual([
        expect.objectContaining({ id: v.id, isIntro: true }),
      ]);
      const me = await request(server)
        .get("/v1/talents/me")
        .set(auth(t.token))
        .expect(200);
      expect(me.body.media).toEqual([
        expect.objectContaining({ id: v.id, isIntro: true }),
      ]);
    });

    it("making the showreel the intro clears its showreel flag and promotes nothing", async () => {
      const t = await makeTalent();
      const reel = await register(t, { kind: "VIDEO" });
      await register(t, { kind: "VIDEO" });
      expect((await flags(t.talentId)).showreel).toEqual([reel.id]);

      const res = await setIntro(t.token, reel.id).expect(200);
      expect(res.body).toMatchObject({ isIntro: true, isShowreel: false });
      expect(await flags(t.talentId)).toEqual({
        intro: [reel.id],
        showreel: [],
      });
    });

    it("making the intro the showreel clears its intro flag", async () => {
      const t = await makeTalent();
      const intro = await register(t, { kind: "VIDEO", isIntro: true });
      await setShowreel(t.token, intro.id).expect(204);
      expect(await flags(t.talentId)).toEqual({
        intro: [],
        showreel: [intro.id],
      });
    });

    it("deleting the showreel does not promote the intro", async () => {
      const t = await makeTalent();
      const reel = await register(t, { kind: "VIDEO" });
      const intro = await register(t, { kind: "VIDEO", isIntro: true });
      await request(server)
        .delete(`/v1/media/${reel.id}`)
        .set(auth(t.token))
        .expect(204);
      expect(await flags(t.talentId)).toEqual({
        intro: [intro.id],
        showreel: [],
      });
    });

    it("refuses a photo as the intro with 400 MEDIA_INTRO_INVALID_KIND", async () => {
      const t = await makeTalent();
      const photo = await register(t);
      const res = await setIntro(t.token, photo.id).expect(400);
      expect(res.body.code).toBe("MEDIA_INTRO_INVALID_KIND");
      expect((await flags(t.talentId)).intro).toEqual([]);
    });

    it("leaves exactly one intro when designations race", async () => {
      const t = await makeTalent();
      const videos = [];
      for (let i = 0; i < 4; i += 1) {
        videos.push(await register(t, { kind: "VIDEO" }));
      }
      const results = await Promise.all(
        videos.map((v) => setIntro(t.token, v.id)),
      );
      expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
      const { intro } = await flags(t.talentId);
      expect(intro).toHaveLength(1);
    });

    it("leaves exactly one intro when intro registers race", async () => {
      const t = await makeTalent();
      const results = await Promise.all(
        [0, 1, 2].map(() => registerReq(t, { kind: "VIDEO", isIntro: true })),
      );
      expect(results.map((r) => r.status)).toEqual([201, 201, 201]);
      expect((await flags(t.talentId)).intro).toHaveLength(1);
    });

    /**
     * Soft-delete `id` right after the service's ownership check reads it,
     * so the delete lands between that check and the flag transaction.
     */
    function deleteAfterOwnershipCheck(id: string): void {
      const original = MediaRepository.prototype.findById;
      jest
        .spyOn(MediaRepository.prototype, "findById")
        .mockImplementation(async function (this: MediaRepository, assetId) {
          const row = await original.call(this, assetId);
          if (assetId === id) {
            await prisma.mediaAsset.update({
              where: { id },
              data: { deletedAt: new Date() },
            });
          }
          return row;
        });
    }

    it("leaves the old intro when the target is deleted before the transaction", async () => {
      const t = await makeTalent();
      const intro = await register(t, { kind: "VIDEO", isIntro: true });
      const target = await register(t, { kind: "VIDEO" });
      deleteAfterOwnershipCheck(target.id);

      await setIntro(t.token, target.id).expect(404);
      expect((await flags(t.talentId)).intro).toEqual([intro.id]);
    });

    it("leaves the old showreel when the target is deleted before the transaction", async () => {
      const t = await makeTalent();
      const reel = await register(t, { kind: "VIDEO" });
      const target = await register(t, { kind: "VIDEO" });
      expect((await flags(t.talentId)).showreel).toEqual([reel.id]);
      deleteAfterOwnershipCheck(target.id);

      await setShowreel(t.token, target.id).expect(404);
      expect((await flags(t.talentId)).showreel).toEqual([reel.id]);
    });
  });

  // ===========================================================================
  // Races with a delete. Each test forces one interleaving deterministically:
  // a spy on the repository's re-read injects a write right after it, an
  // outside transaction holding the talent lock orders the requests that
  // queue behind it, or a barrier on findById lets two requests pass the
  // ownership check before either deletes.
  // ===========================================================================
  describe("races with a delete", () => {
    type ReRead = (...args: unknown[]) => Promise<void>;
    const repoProto = MediaRepository.prototype as unknown as {
      assertLiveVideo: ReRead;
    };

    /** Run `between` right after setIntro / setShowreel re-read the target. */
    function afterReRead(between: () => Promise<unknown>): void {
      const original = repoProto.assertLiveVideo;
      jest
        .spyOn(repoProto, "assertLiveVideo")
        .mockImplementation(async function (this: unknown, ...args) {
          await original.apply(this, args);
          await between();
        });
    }

    /** Soft-delete straight in the database: a writer that takes no lock. */
    const deleteUnlocked = (id: string) =>
      prisma.mediaAsset.update({
        where: { id },
        data: { deletedAt: new Date() },
      });

    /** Backends of this database waiting on a lock, polled up to a limit. */
    async function waitForLockWaiters(
      n: number,
      timeoutMs = 3_000,
    ): Promise<boolean> {
      const until = Date.now() + timeoutMs;
      while (Date.now() < until) {
        const [{ waiting }] = await prisma.$queryRaw<{ waiting: number }[]>`
          SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`;
        if (waiting >= n) return true;
        await new Promise((r) => setTimeout(r, 20));
      }
      return false;
    }

    /** Hold the talent row lock in an outside transaction until released. */
    async function holdTalentLock(talentId: string) {
      let release!: () => void;
      const released = new Promise<void>((r) => (release = r));
      let locked!: () => void;
      const isLocked = new Promise<void>((r) => (locked = r));
      const done = prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT "id" FROM "TalentProfile" WHERE "id" = ${talentId} FOR NO KEY UPDATE`;
          locked();
          await released;
        },
        { timeout: 30_000, maxWait: 10_000 },
      );
      await isLocked;
      return async () => {
        release();
        await done;
      };
    }

    const start = (test: request.Test) =>
      test.then((res) => res as request.Response);
    const deleteReq = (token: string, id: string) =>
      request(server).delete(`/v1/media/${id}`).set(auth(token));

    async function liveShowreels(talentId: string): Promise<string[]> {
      return (await flags(talentId)).showreel;
    }

    it("rolls setIntro back when a delete lands after the re-read, so the old intro stays", async () => {
      const t = await makeTalent();
      const intro = await register(t, { kind: "VIDEO", isIntro: true });
      const target = await register(t, { kind: "VIDEO" });
      afterReRead(() => deleteUnlocked(target.id));

      await setIntro(t.token, target.id).expect(404);
      expect((await flags(t.talentId)).intro).toEqual([intro.id]);
    });

    it("rolls setShowreel back when a delete lands after the re-read, so the old showreel stays", async () => {
      const t = await makeTalent();
      const reel = await register(t, { kind: "VIDEO" });
      const target = await register(t, { kind: "VIDEO" });
      expect(await liveShowreels(t.talentId)).toEqual([reel.id]);
      afterReRead(() => deleteUnlocked(target.id));

      await setShowreel(t.token, target.id).expect(404);
      expect(await liveShowreels(t.talentId)).toEqual([reel.id]);
    });

    it("makes a DELETE of the target wait for an in-flight setShowreel, then self-heals", async () => {
      const t = await makeTalent();
      const reel = await register(t, { kind: "VIDEO" });
      const target = await register(t, { kind: "VIDEO" });
      let deleting: Promise<request.Response> | undefined;
      afterReRead(async () => {
        deleting = start(deleteReq(t.token, target.id));
        // The delete queues behind setShowreel's talent lock.
        expect(await waitForLockWaiters(1)).toBe(true);
      });

      await setShowreel(t.token, target.id).expect(204);
      expect((await deleting!).status).toBe(204);
      // The target became the showreel, then went: the old reel is promoted
      // back from the row as read under the lock. Exactly one showreel.
      expect(await liveShowreels(t.talentId)).toEqual([reel.id]);
    });

    it.each([
      ["the delete first", "delete"],
      ["setShowreel first", "showreel"],
    ] as const)(
      "deleting the showreel while setShowreel on another video waits leaves exactly one showreel (%s)",
      async (_, first) => {
        const t = await makeTalent();
        const reel = await register(t, { kind: "VIDEO" });
        // The oldest video after the reel: what a delete would promote.
        await register(t, { kind: "VIDEO" });
        const third = await register(t, { kind: "VIDEO" });
        expect(await liveShowreels(t.talentId)).toEqual([reel.id]);

        const release = await holdTalentLock(t.talentId);
        const fire = {
          delete: () => start(deleteReq(t.token, reel.id)),
          showreel: () => start(setShowreel(t.token, third.id)),
        };
        const second = first === "delete" ? "showreel" : "delete";
        const a = fire[first]();
        expect(await waitForLockWaiters(1)).toBe(true);
        const b = fire[second]();
        expect(await waitForLockWaiters(2)).toBe(true);
        await release();

        const [ra, rb] = await Promise.all([a, b]);
        expect([ra.status, rb.status]).toEqual([204, 204]);
        expect(await liveShowreels(t.talentId)).toEqual([third.id]);
        const gone = await prisma.mediaAsset.findUniqueOrThrow({
          where: { id: reel.id },
        });
        expect(gone.deletedAt).not.toBeNull();
      },
    );

    it("answers 204 to both of two concurrent deletes and self-heals once, never a 500", async () => {
      const t = await makeTalent();
      const reel = await register(t, { kind: "VIDEO" });
      const other = await register(t, { kind: "VIDEO" });
      // Both requests pass the ownership check before either deletes.
      const original = MediaRepository.prototype.findById;
      let reads = 0;
      let bothRead!: () => void;
      const barrier = new Promise<void>((r) => (bothRead = r));
      jest
        .spyOn(MediaRepository.prototype, "findById")
        .mockImplementation(async function (this: MediaRepository, id) {
          const row = await original.call(this, id);
          if (id === reel.id) {
            reads += 1;
            if (reads === 2) bothRead();
            await Promise.race([
              barrier,
              new Promise((r) => setTimeout(r, 3_000)),
            ]);
          }
          return row;
        });

      const deleteObject = jest.mocked(R2Service.prototype.deleteObject);
      deleteObject.mockClear();
      const results = await Promise.all([
        start(deleteReq(t.token, reel.id)),
        start(deleteReq(t.token, reel.id)),
      ]);
      expect(reads).toBe(2);
      // The loser found nothing to delete under the lock: the asset is gone,
      // which is what it asked for, so it answers 204 too (as before B1).
      expect(results.map((r) => r.status)).toEqual([204, 204]);
      const rows = await prisma.mediaAsset.findMany({
        where: { id: reel.id },
        select: { deletedAt: true, thumbUrl: true },
      });
      expect(rows).toHaveLength(1);
      expect(rows[0].deletedAt).not.toBeNull();
      // Only the winner removes the R2 objects: the file, and its poster
      // when it has one.
      expect(deleteObject).toHaveBeenCalledTimes(rows[0].thumbUrl ? 2 : 1);
      // The showreel self-healed exactly once.
      expect(await liveShowreels(t.talentId)).toEqual([other.id]);
    });
  });

  // ===========================================================================
  describe("counted slots", () => {
    it.each([
      ["DIGITALS", 4, true],
      ["NATURAL", 6, undefined],
    ] as const)(
      "%s holds %i photos and refuses the next add with 409 (addToSlot %s)",
      async (shotType, max, addToSlot) => {
        const t = await makeTalent();
        for (let i = 0; i < max; i += 1) {
          await register(t, { shotType, addToSlot });
        }
        expect(await activeCount(t.talentId, shotType)).toBe(max);

        const refused = await registerReq(t, { shotType, addToSlot }).expect(
          409,
        );
        expect(refused.body.code).toBe("MEDIA_SLOT_FULL");
        expect(refused.body.params).toEqual({ shotType, max });

        const presign = await request(server)
          .post("/v1/media/upload-url")
          .set(auth(t.token))
          .send({
            kind: "IMAGE",
            contentType: "image/jpeg",
            sizeBytes: 1024,
            shotType,
            ...(addToSlot !== undefined && { addToSlot }),
          })
          .expect(409);
        expect(presign.body.code).toBe("MEDIA_SLOT_FULL");
        expect(presign.body.params).toEqual({ shotType, max });

        // Nothing was superseded to make room.
        expect(await activeCount(t.talentId, shotType)).toBe(max);
      },
    );

    it("a deleted photo frees its counted slot", async () => {
      const t = await makeTalent();
      const ids = [];
      for (let i = 0; i < 4; i += 1) {
        ids.push(
          (await register(t, { shotType: "DIGITALS", addToSlot: true })).id,
        );
      }
      await request(server)
        .delete(`/v1/media/${ids[0]}`)
        .set(auth(t.token))
        .expect(204);
      await registerReq(t, { shotType: "DIGITALS", addToSlot: true }).expect(
        201,
      );
      expect(await activeCount(t.talentId, "DIGITALS")).toBe(4);
    });

    it("a typed slot still supersedes (HEADSHOT keeps one photo)", async () => {
      const t = await makeTalent();
      await register(t, { shotType: "HEADSHOT" });
      await register(t, { shotType: "HEADSHOT" });
      expect(await activeCount(t.talentId, "HEADSHOT")).toBe(1);
    });

    it("never lets racing registers overfill DIGITALS", async () => {
      const t = await makeTalent();
      for (let i = 0; i < 3; i += 1) {
        await register(t, { shotType: "DIGITALS", addToSlot: true });
      }
      const results = await Promise.all(
        [0, 1, 2].map(() =>
          registerReq(t, { shotType: "DIGITALS", addToSlot: true }),
        ),
      );
      const statuses = results.map((r) => r.status).sort();
      expect(statuses).toEqual([201, 409, 409]);
      expect(await activeCount(t.talentId, "DIGITALS")).toBe(4);
    });

    it("ignores addToSlot on every other shot type", async () => {
      const t = await makeTalent();
      await register(t, { shotType: "HEADSHOT", addToSlot: true });
      await register(t, { shotType: "HEADSHOT", addToSlot: true });
      expect(await activeCount(t.talentId, "HEADSHOT")).toBe(1);
      for (let i = 0; i < 6; i += 1) {
        await register(t, { shotType: "NATURAL", addToSlot: false });
      }
      await registerReq(t, { shotType: "NATURAL", addToSlot: false }).expect(
        409,
      );
      expect(await activeCount(t.talentId, "NATURAL")).toBe(6);
    });
  });

  // ===========================================================================
  describe("DIGITALS from builds that show one digital (no addToSlot)", () => {
    const digitalsOrder = async (talentId: string) =>
      (
        await prisma.mediaAsset.findMany({
          where: { talentId, deletedAt: null, shotType: "DIGITALS" },
          orderBy: [{ position: "asc" }, { createdAt: "asc" }],
          select: { id: true },
        })
      ).map((r) => r.id);

    it("replaces the digital, as before", async () => {
      const t = await makeTalent();
      const first = await register(t, { shotType: "DIGITALS" });
      const second = await register(t, { shotType: "DIGITALS" });
      expect(await digitalsOrder(t.talentId)).toEqual([second.id]);
      const old = await prisma.mediaAsset.findUniqueOrThrow({
        where: { id: first.id },
      });
      expect(old.deletedAt).not.toBeNull();

      // addToSlot false is the same as absent.
      const third = await register(t, {
        shotType: "DIGITALS",
        addToSlot: false,
      });
      expect(await digitalsOrder(t.talentId)).toEqual([third.id]);
    });

    it("supersedes exactly the first digital in gallery order and takes its place", async () => {
      const t = await makeTalent();
      const a = await register(t, { shotType: "DIGITALS", addToSlot: true });
      const b = await register(t, { shotType: "DIGITALS", addToSlot: true });
      const c = await register(t, { shotType: "DIGITALS", addToSlot: true });
      // The talent moves c to the front: an older build shows c.
      await request(server)
        .patch("/v1/media/order")
        .set(auth(t.token))
        .send({ ids: [c.id, a.id, b.id] })
        .expect(200);

      const replacement = await register(t, { shotType: "DIGITALS" });
      expect(await digitalsOrder(t.talentId)).toEqual([
        replacement.id,
        a.id,
        b.id,
      ]);
      const gone = await prisma.mediaAsset.findUniqueOrThrow({
        where: { id: c.id },
      });
      expect(gone.deletedAt).not.toBeNull();
      // The gallery an older build reads shows the new photo in the cell.
      const list = await request(server)
        .get("/v1/media")
        .set(auth(t.token))
        .expect(200);
      const shown = (list.body as { id: string; shotType: string }[]).find(
        (m) => m.shotType === "DIGITALS",
      );
      expect(shown?.id).toBe(replacement.id);
    });

    it("never answers MEDIA_SLOT_FULL, even with 4 digitals", async () => {
      const t = await makeTalent();
      for (let i = 0; i < 4; i += 1) {
        await register(t, { shotType: "DIGITALS", addToSlot: true });
      }
      await request(server)
        .post("/v1/media/upload-url")
        .set(auth(t.token))
        .send({
          kind: "IMAGE",
          contentType: "image/jpeg",
          sizeBytes: 1024,
          shotType: "DIGITALS",
        })
        .expect(201);
      await registerReq(t, { shotType: "DIGITALS" }).expect(201);
      expect(await activeCount(t.talentId, "DIGITALS")).toBe(4);
    });

    it("keeps the gallery-cap exemption on a replace, not on an add", async () => {
      const t = await makeTalent();
      await register(t, { shotType: "DIGITALS" });
      // Fill the gallery to the cap (15) with portfolio photos.
      await prisma.mediaAsset.createMany({
        data: Array.from({ length: 14 }, (_, i) => ({
          talentId: t.talentId,
          kind: "IMAGE" as const,
          url: `https://media.example/talent/${t.talentId}/image/fill-${i}.jpg`,
          shotType: "OTHER" as const,
          position: i + 1,
        })),
      });
      expect(await activeCount(t.talentId)).toBe(15);

      const presign = (addToSlot?: boolean) =>
        request(server)
          .post("/v1/media/upload-url")
          .set(auth(t.token))
          .send({
            kind: "IMAGE",
            contentType: "image/jpeg",
            sizeBytes: 1024,
            shotType: "DIGITALS",
            ...(addToSlot !== undefined && { addToSlot }),
          });
      await presign().expect(201);
      await registerReq(t, { shotType: "DIGITALS" }).expect(201);
      expect(await activeCount(t.talentId)).toBe(15);

      const refused = await presign(true).expect(409);
      expect(refused.body.code).toBe("MEDIA_LIMIT_REACHED");
      const refusedRegister = await registerReq(t, {
        shotType: "DIGITALS",
        addToSlot: true,
      }).expect(409);
      expect(refusedRegister.body.code).toBe("MEDIA_LIMIT_REACHED");
      expect(await activeCount(t.talentId)).toBe(15);
    });
  });

  // ===========================================================================
  describe("PATCH /v1/media/:id", () => {
    it("relabels a photo's shot type and capture date, and clears them with null", async () => {
      const t = await makeTalent();
      const photo = await register(t);

      const capturedAt = "2026-06-01T00:00:00.000Z";
      const res = await relabel(t.token, photo.id, {
        shotType: "NATURAL",
        capturedAt,
      }).expect(200);
      expect(res.body).toMatchObject({
        id: photo.id,
        shotType: "NATURAL",
        capturedAt,
      });

      const cleared = await relabel(t.token, photo.id, {
        shotType: null,
        capturedAt: null,
      }).expect(200);
      expect(cleared.body).toMatchObject({ shotType: null, capturedAt: null });

      // Absent keys are left alone.
      await relabel(t.token, photo.id, { shotType: "DIGITALS" }).expect(200);
      const row = await prisma.mediaAsset.findUniqueOrThrow({
        where: { id: photo.id },
      });
      expect(row.shotType).toBe("DIGITALS");
      expect(row.capturedAt).toBeNull();
    });

    it("accepts an empty body as a no-op", async () => {
      const t = await makeTalent();
      const photo = await register(t, { shotType: "NATURAL" });
      const res = await relabel(t.token, photo.id, {}).expect(200);
      expect(res.body).toMatchObject({ shotType: "NATURAL" });
    });

    it("refuses a move into a full counted slot with 409 and deletes nothing", async () => {
      const t = await makeTalent();
      for (let i = 0; i < 4; i += 1) {
        await register(t, { shotType: "DIGITALS", addToSlot: true });
      }
      const photo = await register(t, { shotType: "NATURAL" });
      const res = await relabel(t.token, photo.id, {
        shotType: "DIGITALS",
      }).expect(409);
      expect(res.body.code).toBe("MEDIA_SLOT_FULL");
      expect(res.body.params).toEqual({ shotType: "DIGITALS", max: 4 });
      expect(await activeCount(t.talentId)).toBe(5);
      const row = await prisma.mediaAsset.findUniqueOrThrow({
        where: { id: photo.id },
      });
      expect(row.shotType).toBe("NATURAL");
    });

    it("refuses a move into an occupied typed slot with 409 instead of superseding", async () => {
      const t = await makeTalent();
      const headshot = await register(t, { shotType: "HEADSHOT" });
      const photo = await register(t);
      const res = await relabel(t.token, photo.id, {
        shotType: "HEADSHOT",
      }).expect(409);
      expect(res.body).toMatchObject({
        code: "MEDIA_SLOT_FULL",
        params: { shotType: "HEADSHOT", max: 1 },
      });
      const live = await prisma.mediaAsset.findMany({
        where: { talentId: t.talentId, deletedAt: null },
        select: { id: true },
      });
      expect(live.map((r) => r.id).sort()).toEqual(
        [headshot.id, photo.id].sort(),
      );
    });

    it("keeps a photo in its own full slot when relabelled to the same type", async () => {
      const t = await makeTalent();
      const ids = [];
      for (let i = 0; i < 4; i += 1) {
        ids.push(
          (await register(t, { shotType: "DIGITALS", addToSlot: true })).id,
        );
      }
      await relabel(t.token, ids[0], { shotType: "DIGITALS" }).expect(200);
    });

    it("refuses a VIDEO with 400 MEDIA_SHOT_TYPE_INVALID_KIND", async () => {
      const t = await makeTalent();
      const video = await register(t, { kind: "VIDEO" });
      const res = await relabel(t.token, video.id, {
        shotType: "NATURAL",
      }).expect(400);
      expect(res.body.code).toBe("MEDIA_SHOT_TYPE_INVALID_KIND");
    });

    it("refuses a future capture date and an unknown shot type", async () => {
      const t = await makeTalent();
      const photo = await register(t);
      const future = new Date(Date.now() + 86_400_000 * 30).toISOString();
      const res = await relabel(t.token, photo.id, { capturedAt: future });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("MEDIA_CAPTURED_AT_INVALID");
      const unknown = await relabel(t.token, photo.id, {
        shotType: "CANDID",
      }).expect(400);
      expect(unknown.body.code).toBe("VALIDATION_FAILED");
    });
  });

  // ===========================================================================
  describe("order and primary under the talent lock", () => {
    it("PATCH /v1/media/order reorders, and POST /:id/primary leaves exactly one primary", async () => {
      const t = await makeTalent();
      const a = await register(t);
      const b = await register(t);
      const c = await register(t);

      const res = await request(server)
        .patch("/v1/media/order")
        .set(auth(t.token))
        .send({ ids: [c.id, a.id, b.id] })
        .expect(200);
      expect((res.body as { id: string }[]).map((m) => m.id)).toEqual([
        c.id,
        a.id,
        b.id,
      ]);

      await request(server)
        .post(`/v1/media/${b.id}/primary`)
        .set(auth(t.token))
        .expect(204);
      const primaries = await prisma.mediaAsset.findMany({
        where: { talentId: t.talentId, deletedAt: null, isPrimary: true },
        select: { id: true },
      });
      expect(primaries).toEqual([{ id: b.id }]);
    });

    it("a reorder racing a showreel delete never fails, and one showreel remains", async () => {
      const t = await makeTalent();
      const reel = await register(t, { kind: "VIDEO" });
      const other = await register(t, { kind: "VIDEO" });
      const photo = await register(t);

      const [ordered, deleted] = await Promise.all([
        request(server)
          .patch("/v1/media/order")
          .set(auth(t.token))
          .send({ ids: [other.id, photo.id, reel.id] })
          .then((r) => r),
        request(server)
          .delete(`/v1/media/${reel.id}`)
          .set(auth(t.token))
          .then((r) => r),
      ]);
      // The reorder runs first (200) or after the delete, when its id set
      // is stale (409 MEDIA_ORDER_INVALID); never a 500 from a deadlock.
      expect([200, 409]).toContain(ordered.status);
      expect(deleted.status).toBe(204);
      expect((await flags(t.talentId)).showreel).toEqual([other.id]);
    });
  });

  // ===========================================================================
  describe("auth", () => {
    it("answers 401 without a token", async () => {
      const t = await makeTalent();
      const v = await register(t, { kind: "VIDEO" });
      await request(server).post(`/v1/media/${v.id}/intro`).expect(401);
      await request(server).delete(`/v1/media/${v.id}/intro`).expect(401);
      await request(server)
        .patch(`/v1/media/${v.id}`)
        .send({ shotType: null })
        .expect(401);
    });

    it("refuses producers with 403", async () => {
      const t = await makeTalent();
      const v = await register(t, { kind: "VIDEO" });
      const p = await register(t);
      const producer = await makeProducer();
      await setIntro(producer, v.id).expect(403);
      await clearIntro(producer, v.id).expect(403);
      await relabel(producer, p.id, { shotType: "NATURAL" }).expect(403);
      expect((await flags(t.talentId)).intro).toEqual([]);
    });

    it("refuses another talent's asset with 403 MEDIA_NOT_OWNED and changes nothing", async () => {
      const owner = await makeTalent();
      const other = await makeTalent();
      const v = await register(owner, { kind: "VIDEO", isIntro: true });
      const p = await register(owner, { shotType: "NATURAL" });

      const set = await setIntro(other.token, v.id).expect(403);
      expect(set.body.code).toBe("MEDIA_NOT_OWNED");
      const clear = await clearIntro(other.token, v.id).expect(403);
      expect(clear.body.code).toBe("MEDIA_NOT_OWNED");
      const patch = await relabel(other.token, p.id, {
        shotType: "DIGITALS",
      }).expect(403);
      expect(patch.body.code).toBe("MEDIA_NOT_OWNED");

      expect((await flags(owner.talentId)).intro).toEqual([v.id]);
      const row = await prisma.mediaAsset.findUniqueOrThrow({
        where: { id: p.id },
      });
      expect(row.shotType).toBe("NATURAL");
    });

    it("answers 404 for a missing or deleted asset", async () => {
      const t = await makeTalent();
      const v = await register(t, { kind: "VIDEO" });
      await request(server)
        .delete(`/v1/media/${v.id}`)
        .set(auth(t.token))
        .expect(204);
      await setIntro(t.token, v.id).expect(404);
      await clearIntro(t.token, v.id).expect(404);
      await setIntro(t.token, "01J00000000000000000000000").expect(404);
      await relabel(t.token, "01J00000000000000000000000", {}).expect(404);
    });
  });
});
