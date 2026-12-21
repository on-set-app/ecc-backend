// =============================================================================
// UX phase B3b — talent measurements and the voice sample, end to end:
//   - POST / PATCH /v1/talents/me take inseamCm, shouldersCm and topSize
//     (absent leaves, null erases, out of range is 400 VALIDATION_FAILED at
//     the key's path);
//   - the public profile reads give inseam and shoulders like chest / waist
//     / hips (the owner, verified producers and admins see them, everyone
//     else null), and topSize like clothingSize (every audience);
//   - the voice sample (media kind AUDIO): presign, register, replace (one
//     live row, also under concurrency, and the replaced object is removed
//     from storage), delete; it never enters the gallery (GET /v1/media, the
//     profile's `media`, reorder, the gallery cap), it is refused by the
//     gallery endpoints, it rides on `voiceSample` for every audience that
//     gets `media`, and apply refuses its id;
//   - a live sample from the retired per-dialect voice-over is never served
//     as the voice sample, and the next register supersedes it;
//   - the sample is withheld with the profile from a blocked producer, and
//     while the profile is hidden by its owner or by moderation;
//   - auth: no token 401, a producer 403, another talent's sample 403.
// R2 is replaced by spies on R2Service (headObject / deleteObject).
// =============================================================================
import request from "supertest";
import type { Server } from "node:http";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { R2Service } from "../../src/infra/media/r2.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

interface TalentActor {
  readonly talentId: string;
  readonly slug: string;
  readonly token: string;
}

describe("integration — talent measurements and voice sample (UX phase B3b)", () => {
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
    // R2Service is provided by more than one module: spy on the prototype.
    const r2 = R2Service.prototype;
    jest.spyOn(r2, "headObject").mockImplementation((key: string) =>
      Promise.resolve({
        exists: true,
        contentLength: 2048,
        contentType: key.includes("/audio/")
          ? "audio/mp4"
          : key.includes("/video/")
            ? "video/mp4"
            : "image/jpeg",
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
    return `+2015${String(phoneSeq).padStart(8, "0")}`;
  }

  async function makeUser(role: "TALENT" | "PRODUCER" | "ADMIN") {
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
    const slug = `b3b-talent-${phoneSeq}`;
    const talent = await prisma.talentProfile.create({
      data: {
        userId,
        displayName: `Talent ${phoneSeq}`,
        slug,
        dob: new Date("1995-06-15T00:00:00.000Z"),
        gender: "FEMALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR", "MODEL"],
        languages: ["ARABIC"],
        skills: [],
        dialects: [],
        openToTravel: false,
      },
    });
    return { talentId: talent.id, slug, token };
  }

  async function makeProducer(verified: boolean): Promise<string> {
    const { userId, token } = await makeUser("PRODUCER");
    await prisma.producerProfile.create({
      data: {
        userId,
        companyName: "Mizan",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified,
        canSearchTalent: true,
      },
    });
    return token;
  }

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  /** A published project with one open role a female talent may apply to. */
  async function liveRole(): Promise<string> {
    const producer = await makeProducer(true);
    const admin = await makeUser("ADMIN");
    const project = await request(server)
      .post("/v1/projects")
      .set(auth(producer))
      .send({
        title: "Voice sample project",
        type: "FILM",
        description: "A long enough description to satisfy the schema.",
        city: "Cairo",
        governorate: "Cairo",
        shootStart: "2027-04-15T00:00:00.000Z",
        shootEnd: "2027-04-30T00:00:00.000Z",
        applyDeadline: "2027-04-10T00:00:00.000Z",
      })
      .expect(201);
    const role = await request(server)
      .post(`/v1/projects/${project.body.id}/roles`)
      .set(auth(producer))
      .send({
        title: "Lead role",
        headcount: 1,
        gender: "FEMALE",
        ageMin: 20,
        ageMax: 45,
        category: "ACTOR",
        requiredSkills: [],
        dialects: [],
        payStatus: "PAID",
        payAmountEgp: 50000,
        description: "A meaty lead role with several primary scenes.",
      })
      .expect(201);
    await request(server)
      .post(`/v1/projects/${project.body.id}/submit`)
      .set(auth(producer))
      .expect(201);
    await request(server)
      .post(`/v1/admin/projects/${project.body.id}/approve`)
      .set(auth(admin.token))
      .expect(200);
    return role.body.id as string;
  }
  const patchMe = (token: string, body: object) =>
    request(server).patch("/v1/talents/me").set(auth(token)).send(body);
  const getMe = (token: string) =>
    request(server).get("/v1/talents/me").set(auth(token)).expect(200);

  function nextKey(t: TalentActor, kind: "image" | "audio", ext: string) {
    keySeq += 1;
    return `talent/${t.talentId}/${kind}/b3b-${keySeq}.${ext}`;
  }

  const registerVoice = (t: TalentActor, extra: object = {}) =>
    request(server)
      .post("/v1/media")
      .set(auth(t.token))
      .send({
        key: nextKey(t, "audio", "m4a"),
        kind: "AUDIO",
        durationMs: 20_000,
        ...extra,
      });

  async function registerPhoto(t: TalentActor): Promise<string> {
    const res = await request(server)
      .post("/v1/media")
      .set(auth(t.token))
      .send({ key: nextKey(t, "image", "jpg"), kind: "IMAGE" })
      .expect(201);
    return res.body.id as string;
  }

  /** The storage key behind a public media URL (what deleteObject gets). */
  const keyOf = (url: string) => url.slice(url.indexOf("talent/"));

  const liveVoiceIds = async (talentId: string) =>
    (
      await prisma.mediaAsset.findMany({
        where: { talentId, kind: "AUDIO", deletedAt: null },
        select: { id: true },
      })
    ).map((m) => m.id);

  // ===========================================================================
  // Measurements
  // ===========================================================================
  describe("measurements", () => {
    it("PATCH writes, absent leaves and null erases", async () => {
      const t = await makeTalent();
      await patchMe(t.token, {
        inseamCm: 82,
        shouldersCm: 41,
        topSize: "M",
      }).expect(200);
      expect((await getMe(t.token)).body).toMatchObject({
        inseamCm: 82,
        shouldersCm: 41,
        topSize: "M",
      });

      await patchMe(t.token, { bio: "Hello" }).expect(200);
      expect((await getMe(t.token)).body).toMatchObject({
        inseamCm: 82,
        shouldersCm: 41,
        topSize: "M",
      });

      await patchMe(t.token, { inseamCm: null, topSize: null }).expect(200);
      expect((await getMe(t.token)).body).toMatchObject({
        inseamCm: null,
        shouldersCm: 41,
        topSize: null,
      });
    });

    it("POST /v1/talents/me stores them on create", async () => {
      const { token } = await makeUser("TALENT");
      const res = await request(server)
        .post("/v1/talents/me")
        .set(auth(token))
        .send({
          displayName: "Salma",
          gender: "FEMALE",
          dob: "1998-03-01T00:00:00.000Z",
          governorate: "Cairo",
          city: "Cairo",
          categories: ["MODEL"],
          inseamCm: 78,
          shouldersCm: 38,
          topSize: "S",
        })
        .expect(201);
      expect(res.body).toMatchObject({
        inseamCm: 78,
        shouldersCm: 38,
        topSize: "S",
      });
    });

    it.each([
      ["inseamCm", 29],
      ["inseamCm", 131],
      ["inseamCm", 80.5],
      ["shouldersCm", 19],
      ["shouldersCm", 81],
      ["topSize", "XXXL"],
    ])("refuses %s = %j with 400 at its path", async (key, value) => {
      const t = await makeTalent();
      const res = await patchMe(t.token, { [key]: value }).expect(400);
      expect(res.body.code).toBe("VALIDATION_FAILED");
      const paths = (
        res.body.params.issues as { path: (string | number)[] }[]
      ).map((i) => i.path.join("."));
      expect(paths).toEqual([key]);
    });

    it.each([
      ["a verified producer", "verified", true],
      ["an unverified producer", "unverified", false],
      ["an admin", "admin", true],
      ["the public", "anonymous", false],
      ["another talent", "talent", false],
    ])(
      "reads inseam and shoulders like chest / waist / hips, and top size like clothing size, for %s",
      async (_, who, sees) => {
        const t = await makeTalent();
        await prisma.talentProfile.update({
          where: { id: t.talentId },
          data: {
            chestCm: 88,
            inseamCm: 80,
            shouldersCm: 40,
            clothingSize: "M",
            topSize: "L",
          },
        });
        let token: string | null = null;
        if (who === "verified") token = await makeProducer(true);
        if (who === "unverified") token = await makeProducer(false);
        if (who === "admin") token = (await makeUser("ADMIN")).token;
        if (who === "talent") token = (await makeTalent()).token;

        for (const path of [
          `/v1/public/talents/${t.talentId}`,
          `/v1/public/talents/by-slug/${t.slug}`,
        ]) {
          const req = request(server).get(path);
          if (token) req.set(auth(token));
          const res = await req.expect(200);
          expect([
            res.body.chestCm,
            res.body.inseamCm,
            res.body.shouldersCm,
          ]).toEqual(sees ? [88, 80, 40] : [null, null, null]);
          // Every audience, as clothingSize.
          expect([res.body.clothingSize, res.body.topSize]).toEqual(["M", "L"]);
        }
      },
    );
  });

  // ===========================================================================
  // Voice sample
  // ===========================================================================
  describe("voice sample", () => {
    it("presigns an audio upload under audio/ and refuses other types and sizes", async () => {
      const t = await makeTalent();
      const ok = await request(server)
        .post("/v1/media/upload-url")
        .set(auth(t.token))
        .send({ kind: "AUDIO", contentType: "audio/x-m4a", sizeBytes: 4096 })
        .expect(201);
      expect(ok.body.key).toMatch(
        new RegExp(`^talent/${t.talentId}/audio/[0-9A-Z]{26}\\.m4a$`),
      );

      const wrongType = await request(server)
        .post("/v1/media/upload-url")
        .set(auth(t.token))
        .send({ kind: "AUDIO", contentType: "video/mp4", sizeBytes: 4096 })
        .expect(415);
      expect(wrongType.body.code).toBe("MEDIA_CONTENT_TYPE_UNSUPPORTED");

      const tooBig = await request(server)
        .post("/v1/media/upload-url")
        .set(auth(t.token))
        .send({
          kind: "AUDIO",
          contentType: "audio/mpeg",
          sizeBytes: 10 * 1024 * 1024 + 1,
        })
        .expect(413);
      expect(tooBig.body.code).toBe("MEDIA_TOO_LARGE");
    });

    it("registers, replaces and deletes the one voice sample", async () => {
      const t = await makeTalent();
      await registerPhoto(t);

      const first = await registerVoice(t).expect(201);
      expect(first.body).toMatchObject({
        kind: "AUDIO",
        isPrimary: false,
        isShowreel: false,
        thumbUrl: null,
        durationMs: 20_000,
      });
      expect(await liveVoiceIds(t.talentId)).toEqual([first.body.id]);

      const deleteObject = jest.mocked(R2Service.prototype.deleteObject);
      deleteObject.mockClear();
      const second = await registerVoice(t, { durationMs: 30_000 }).expect(201);
      expect(await liveVoiceIds(t.talentId)).toEqual([second.body.id]);
      // The replaced object goes too (best-effort, after commit).
      expect(deleteObject.mock.calls).toEqual([
        [keyOf(first.body.url as string)],
      ]);
      const me = await getMe(t.token);
      expect(me.body.voiceSample).toMatchObject({
        id: second.body.id,
        kind: "AUDIO",
        durationMs: 30_000,
      });
      expect(me.body.media.map((m: { kind: string }) => m.kind)).toEqual([
        "IMAGE",
      ]);

      await request(server)
        .delete(`/v1/media/${second.body.id}`)
        .set(auth(t.token))
        .expect(204);
      expect(await liveVoiceIds(t.talentId)).toEqual([]);
      expect((await getMe(t.token)).body.voiceSample).toBeNull();
    });

    it("never shows a live retired dialect sample, and supersedes it with the next one", async () => {
      const t = await makeTalent();
      // What the revision before round 3's retirement could still write.
      const legacy = await prisma.mediaAsset.create({
        data: {
          talentId: t.talentId,
          kind: "AUDIO",
          url: ctx.app
            .get(R2Service, { strict: false })
            .publicUrlFor(`talent/${t.talentId}/audio/legacy-egyptian.m4a`),
          dialect: "EGYPTIAN",
        },
      });
      for (const res of [
        await getMe(t.token),
        await request(server).get(`/v1/public/talents/${t.talentId}`),
      ]) {
        expect(res.body.voiceSample).toBeNull();
        expect(JSON.stringify(res.body)).not.toContain(legacy.url);
      }

      const deleteObject = jest.mocked(R2Service.prototype.deleteObject);
      deleteObject.mockClear();
      const voice = await registerVoice(t).expect(201);
      expect(await liveVoiceIds(t.talentId)).toEqual([voice.body.id]);
      expect(deleteObject.mock.calls).toEqual([[keyOf(legacy.url)]]);
      expect((await getMe(t.token)).body.voiceSample.id).toBe(voice.body.id);
    });

    it("keeps one live sample when two registers race", async () => {
      const t = await makeTalent();
      const results = await Promise.all([
        registerVoice(t),
        registerVoice(t),
        registerVoice(t),
      ]);
      expect(results.map((r) => r.status)).toEqual([201, 201, 201]);
      const live = await liveVoiceIds(t.talentId);
      expect(live).toHaveLength(1);
      expect(results.map((r) => r.body.id)).toContain(live[0]);
    });

    it("never counts against a full gallery", async () => {
      const t = await makeTalent();
      for (let i = 0; i < 15; i += 1) await registerPhoto(t);
      await request(server)
        .post("/v1/media/upload-url")
        .set(auth(t.token))
        .send({ kind: "AUDIO", contentType: "audio/mp4", sizeBytes: 4096 })
        .expect(201);
      await registerVoice(t).expect(201);
      const full = await request(server)
        .post("/v1/media")
        .set(auth(t.token))
        .send({ key: nextKey(t, "image", "jpg"), kind: "IMAGE" })
        .expect(409);
      expect(full.body.code).toBe("MEDIA_LIMIT_REACHED");
    });

    it.each([
      ["isPrimary", true],
      ["thumbKey", "thumb"],
      ["shotType", "HEADSHOT"],
      ["capturedAt", "2026-01-01T00:00:00.000Z"],
      ["isIntro", true],
    ])("refuses %s on a voice sample with 400", async (key, value) => {
      const t = await makeTalent();
      const body =
        key === "thumbKey"
          ? { thumbKey: `talent/${t.talentId}/thumb/x.jpg` }
          : { [key]: value };
      const res = await registerVoice(t, body).expect(400);
      expect(res.body.code).toBe("VALIDATION_FAILED");
      expect(await liveVoiceIds(t.talentId)).toEqual([]);
    });

    it("refuses an object that is not audio", async () => {
      const t = await makeTalent();
      jest.spyOn(R2Service.prototype, "headObject").mockResolvedValue({
        exists: true,
        contentLength: 2048,
        contentType: "image/jpeg",
      });
      const res = await registerVoice(t).expect(415);
      expect(res.body.code).toBe("MEDIA_CONTENT_TYPE_UNSUPPORTED");
    });

    it("stays out of the gallery endpoints", async () => {
      const t = await makeTalent();
      const photo = await registerPhoto(t);
      const voice = (await registerVoice(t).expect(201)).body.id as string;

      const list = await request(server)
        .get("/v1/media")
        .set(auth(t.token))
        .expect(200);
      expect(list.body.map((m: { id: string }) => m.id)).toEqual([photo]);

      const reorder = await request(server)
        .patch("/v1/media/order")
        .set(auth(t.token))
        .send({ ids: [photo, voice] })
        .expect(409);
      expect(reorder.body.code).toBe("MEDIA_ORDER_INVALID");

      // Built one at a time: supertest binds the server when a request is
      // created, so a list of pending requests would race its own sockets.
      const refusals: [number, string, () => request.Test][] = [
        [
          422,
          "MEDIA_PRIMARY_INVALID_KIND",
          () =>
            request(server)
              .post(`/v1/media/${voice}/primary`)
              .set(auth(t.token)),
        ],
        [
          422,
          "MEDIA_SHOWREEL_INVALID_KIND",
          () =>
            request(server)
              .post(`/v1/media/${voice}/showreel`)
              .set(auth(t.token)),
        ],
        [
          400,
          "MEDIA_INTRO_INVALID_KIND",
          () =>
            request(server).post(`/v1/media/${voice}/intro`).set(auth(t.token)),
        ],
        [
          400,
          "MEDIA_SHOT_TYPE_INVALID_KIND",
          () =>
            request(server)
              .patch(`/v1/media/${voice}`)
              .set(auth(t.token))
              .send({ shotType: "HEADSHOT" }),
        ],
      ];
      for (const [status, code, call] of refusals) {
        const res = await call();
        expect([res.status, res.body.code]).toEqual([status, code]);
      }
      // Clearing an intro it never had is the same no-op as for any asset.
      await request(server)
        .delete(`/v1/media/${voice}/intro`)
        .set(auth(t.token))
        .expect(200);
      expect(await liveVoiceIds(t.talentId)).toEqual([voice]);
    });

    it("survives an older build's whole-profile save and gallery reorder", async () => {
      const t = await makeTalent();
      await patchMe(t.token, {
        inseamCm: 80,
        shouldersCm: 40,
        topSize: "S",
      }).expect(200);
      const first = await registerPhoto(t);
      const second = await registerPhoto(t);
      const voice = (await registerVoice(t).expect(201)).body.id as string;

      // The edit screen's body: the fields it knows, read back as they are.
      const own = (await getMe(t.token)).body;
      await patchMe(t.token, {
        displayName: own.displayName,
        bio: "Edited on an older build.",
        openToTravel: own.openToTravel,
        categories: own.categories,
        dialects: own.dialects,
        governorate: own.governorate,
        languages: own.languages,
        gender: own.gender,
        socialLinks: own.socialLinks,
      }).expect(200);
      // Its gallery screen reorders the ids GET /v1/media gave it.
      const gallery = await request(server)
        .get("/v1/media")
        .set(auth(t.token))
        .expect(200);
      expect(gallery.body.map((m: { id: string }) => m.id)).toEqual([
        first,
        second,
      ]);
      await request(server)
        .patch("/v1/media/order")
        .set(auth(t.token))
        .send({ ids: [second, first] })
        .expect(200);

      const after = (await getMe(t.token)).body;
      expect(after).toMatchObject({
        bio: "Edited on an older build.",
        inseamCm: 80,
        shouldersCm: 40,
        topSize: "S",
        voiceSample: { id: voice, kind: "AUDIO" },
      });
      expect(after.media.map((m: { id: string }) => m.id)).toEqual([
        second,
        first,
      ]);
    });

    it.each([
      ["a verified producer", "verified"],
      ["the public", "anonymous"],
      ["another talent", "talent"],
      ["an admin", "admin"],
    ])("goes to %s with the profile, never in `media`", async (_, who) => {
      const t = await makeTalent();
      await registerPhoto(t);
      const voice = (await registerVoice(t).expect(201)).body.id as string;
      let token: string | null = null;
      if (who === "verified") token = await makeProducer(true);
      if (who === "talent") token = (await makeTalent()).token;
      if (who === "admin") token = (await makeUser("ADMIN")).token;
      const req = request(server).get(`/v1/public/talents/${t.talentId}`);
      if (token) req.set(auth(token));
      const res = await req.expect(200);
      expect(res.body.voiceSample).toMatchObject({ id: voice, kind: "AUDIO" });
      expect(
        (res.body.media as { kind: string }[]).every((m) => m.kind !== "AUDIO"),
      ).toBe(true);
    });

    it.each([
      ["a producer the talent blocked", "blocked"],
      ["a HIDDEN profile", "hidden"],
      ["a moderation hide", "moderated"],
    ] as const)("is withheld with the profile from %s", async (_, withheld) => {
      const t = await makeTalent();
      await registerPhoto(t);
      const voice = await registerVoice(t).expect(201);
      const producer = await makeProducer(true);
      const { id: producerId } =
        await prisma.producerProfile.findFirstOrThrow();
      await prisma.talentProfile.update({
        where: { id: t.talentId },
        data:
          withheld === "blocked"
            ? { blockedProducers: [producerId] }
            : withheld === "hidden"
              ? { visibility: "HIDDEN" }
              : { hiddenAt: new Date() },
      });

      // Built one at a time (see "stays out of the gallery endpoints").
      const reads: (() => request.Test)[] = [
        () =>
          request(server).get(`/v1/talents/${t.talentId}`).set(auth(producer)),
        () =>
          request(server)
            .get(`/v1/public/talents/by-slug/${t.slug}`)
            .set(auth(producer)),
      ];
      if (withheld !== "blocked") {
        // Nobody but the owner reads a hidden profile.
        reads.push(
          () => request(server).get(`/v1/public/talents/${t.talentId}`),
          () => request(server).get(`/v1/public/talents/by-slug/${t.slug}`),
        );
      }
      for (const read of reads) {
        const res = await read();
        expect(res.status).toBe(404);
        expect(res.body).not.toHaveProperty("voiceSample");
        expect(JSON.stringify(res.body)).not.toContain(voice.body.url);
      }
      // The owner still has it.
      expect((await getMe(t.token)).body.voiceSample.id).toBe(voice.body.id);
    });

    it("is listed on the admin user detail with the rest of the media", async () => {
      const t = await makeTalent();
      const voice = (await registerVoice(t).expect(201)).body.id as string;
      const admin = await makeUser("ADMIN");
      const talentUser = await prisma.talentProfile.findUniqueOrThrow({
        where: { id: t.talentId },
      });
      const res = await request(server)
        .get(`/v1/admin/users/${talentUser.userId}`)
        .set(auth(admin.token))
        .expect(200);
      expect(res.body.media.map((m: { id: string }) => m.id)).toContain(voice);
    });

    it("refuses the voice sample's id as application media", async () => {
      const roleId = await liveRole();
      const t = await makeTalent();
      const photo = await registerPhoto(t);
      const voice = (await registerVoice(t).expect(201)).body.id as string;
      const res = await request(server)
        .post(`/v1/roles/${roleId}/applications`)
        .set(auth(t.token))
        .send({ selectedMediaIds: [photo, voice] })
        .expect(403);
      expect(res.body.code).toBe("APPLICATION_NOT_ALLOWED");
      expect(await prisma.application.count({ where: { roleId } })).toBe(0);

      const applied = await request(server)
        .post(`/v1/roles/${roleId}/applications`)
        .set(auth(t.token))
        .send({ selectedMediaIds: [photo] })
        .expect(201);
      expect(applied.body.selectedMediaIds).toEqual([photo]);
    });

    it("answers 401 without a token, 403 for a producer, 403 for another talent's sample", async () => {
      const t = await makeTalent();
      const voice = (await registerVoice(t).expect(201)).body.id as string;

      await request(server)
        .post("/v1/media/upload-url")
        .send({ kind: "AUDIO", contentType: "audio/mp4", sizeBytes: 4096 })
        .expect(401);
      await request(server)
        .post("/v1/media")
        .send({ key: nextKey(t, "audio", "m4a"), kind: "AUDIO" })
        .expect(401);

      const producer = await makeProducer(true);
      await request(server)
        .post("/v1/media/upload-url")
        .set(auth(producer))
        .send({ kind: "AUDIO", contentType: "audio/mp4", sizeBytes: 4096 })
        .expect(403);

      const other = await makeTalent();
      const del = await request(server)
        .delete(`/v1/media/${voice}`)
        .set(auth(other.token))
        .expect(403);
      expect(del.body.code).toBe("MEDIA_NOT_OWNED");
      const foreignKey = await request(server)
        .post("/v1/media")
        .set(auth(other.token))
        .send({ key: nextKey(t, "audio", "m4a"), kind: "AUDIO" })
        .expect(409);
      expect(foreignKey.body.code).toBe("MEDIA_UPLOAD_MISMATCH");
      expect(await liveVoiceIds(t.talentId)).toEqual([voice]);
    });
  });
});
