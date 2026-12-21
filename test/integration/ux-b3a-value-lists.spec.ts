// =============================================================================
// UX phase B3a — the new value lists end to end (docs/ux-phase/B3a-value-lists.md):
//   - an old app's values (gender OTHER, availability BUSY + busyUntil and
//     NOT_LOOKING, travel INTERNATIONAL, visibility APPLICATIONS_ONLY) are
//     accepted and stored as their new values, and read back mapped;
//   - the new values (LIMITED / NOT_AVAILABLE + availableFrom, selected
//     governorates, build) round-trip with their rules;
//   - VERIFIED_PRODUCERS: listed and opened for a producer whose
//     verification is live, on every path a producer reaches a profile by
//     (search, profile by id and slug, saved talent, invitations, role-match
//     alerts), and through an application or a booking for anyone else;
//   - a HIDDEN talent may apply;
//   - the look and level filters on GET /v1/talents, alone and together,
//     under the existing rules;
//   - role criteria on POST /v1/projects/:projectId/roles and
//     PATCH /v1/roles/:id, and in the role feed.
// =============================================================================
import request from "supertest";
import type { Server } from "node:http";

import type { Prisma } from "@prisma/client";

import { toPlatformDay } from "../../src/shared";
import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { DiscoveryRepository } from "../../src/modules/discovery/discovery.repository";
import { createTestApp, type TestApp } from "../helpers/test-app";

type Verification = "live" | "lapsed" | "never";

interface Party {
  userId: string;
  token: string;
}
interface Producer extends Party {
  producerId: string;
}
interface Talent extends Party {
  talentId: string;
  slug: string;
}

/** `YYYY-MM-DD` that many days after the current Cairo day. */
function daysAhead(n: number): string {
  const [y, m, d] = toPlatformDay(new Date()).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

const VERIFICATION: Record<
  Verification,
  Partial<Prisma.ProducerProfileUncheckedCreateInput>
> = {
  live: {
    verified: true,
    verifiedAt: new Date(Date.now() - 30 * 86_400_000),
    verificationExpiresAt: new Date(Date.now() + 300 * 86_400_000),
  },
  lapsed: {
    verified: true,
    verifiedAt: new Date(Date.now() - 400 * 86_400_000),
    verificationExpiresAt: new Date(Date.now() - 86_400_000),
  },
  never: { verified: false },
};

const ROLE_BODY = {
  title: "Lead role",
  headcount: 1,
  gender: "FEMALE",
  ageMin: 25,
  ageMax: 40,
  category: "ACTOR",
  requiredSkills: [],
  dialects: [],
  payStatus: "PAID",
  payAmountEgp: 50000,
  description: "A meaty lead role with several primary scenes.",
};

const CRITERIA = {
  eyeColor: "BLACK",
  hairColor: "DARK_BROWN",
  build: "ATHLETIC",
  clothingSize: "M",
  languageLevel: "بطلاقة",
  experienceLevel: "خبرة متوسطة",
  professionalLevel: "مؤهل",
  licenceLevel: "معايا رخصة",
  stuntLevel: "معتمد",
  accentLevel: "جاهز للأداء",
} as const;

describe("integration — value lists (UX phase B3a)", () => {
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

  const nextPhone = () => `+2010773311${String(++phoneSeq).padStart(3, "0")}`;

  async function makeUser(role: "TALENT" | "PRODUCER" | "ADMIN") {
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
    verification: Verification = "live",
  ): Promise<Producer> {
    const user = await makeUser("PRODUCER");
    const profile = await prisma.producerProfile.create({
      data: {
        userId: user.userId,
        companyName: "Nile Studio",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        canSearchTalent: true,
        ...VERIFICATION[verification],
      },
    });
    return { ...user, producerId: profile.id };
  }

  async function makeTalent(
    data: Partial<Prisma.TalentProfileUncheckedCreateInput> = {},
  ): Promise<Talent> {
    const user = await makeUser("TALENT");
    const slug = `b3a-talent-${phoneSeq}`;
    const talent = await prisma.talentProfile.create({
      data: {
        userId: user.userId,
        displayName: `Talent ${phoneSeq}`,
        slug,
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
    return { ...user, talentId: talent.id, slug };
  }

  async function makeRole(
    producerId: string,
    data: Partial<Prisma.RoleUncheckedCreateWithoutProjectInput> = {},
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
            ...data,
          },
        },
      },
      include: { roles: true },
    });
    return project.roles[0].id;
  }

  const apply = (talentId: string, roleId: string) =>
    prisma.application.create({
      data: { talentId, roleId, selectedMediaIds: [], status: "SUBMITTED" },
    });

  const row = (talentId: string) =>
    prisma.talentProfile.findUniqueOrThrow({ where: { id: talentId } });

  // ---------------------------------------------------------------------------
  // HTTP
  // ---------------------------------------------------------------------------

  const as = (party: Party) => ({
    get: (path: string) =>
      request(server).get(path).set("Authorization", `Bearer ${party.token}`),
    post: (path: string, body: object = {}) =>
      request(server)
        .post(path)
        .set("Authorization", `Bearer ${party.token}`)
        .send(body),
    patch: (path: string, body: object) =>
      request(server)
        .patch(path)
        .set("Authorization", `Bearer ${party.token}`)
        .send(body),
  });

  async function searchIds(
    producer: Party,
    query: Record<string, string> = {},
  ): Promise<string[]> {
    const qs = new URLSearchParams({ limit: "50", ...query });
    const res = await as(producer).get(`/v1/talents?${qs}`).expect(200);
    return (res.body.items as { id: string }[]).map((i) => i.id).sort();
  }

  function issuePaths(body: {
    params?: { issues?: { path: (string | number)[] }[] };
  }): string[] {
    return (body.params?.issues ?? []).map((i) => i.path.join("."));
  }

  // ===========================================================================
  // An old app's request shapes
  // ===========================================================================

  describe("an old app's values", () => {
    it("POST /v1/talents/me stores OTHER, BUSY + busyUntil and INTERNATIONAL as their new values", async () => {
      const user = await makeUser("TALENT");
      const res = await as(user)
        .post("/v1/talents/me", {
          displayName: "Salma",
          gender: "OTHER",
          dob: "1998-03-01T00:00:00.000Z",
          governorate: "Cairo",
          categories: ["ACTOR"],
          availabilityStatus: "BUSY",
          busyUntil: daysAhead(10),
          travelReadiness: "INTERNATIONAL",
        })
        .expect(201);
      expect(res.body).toMatchObject({
        gender: "PREFER_NOT_TO_SAY",
        availabilityStatus: "NOT_AVAILABLE",
        availableFrom: daysAhead(11),
        busyUntil: daysAhead(10),
        travelReadiness: "ALL_EGYPT",
        openToTravel: true,
        travelGovernorates: [],
      });
      const stored = await row(res.body.id as string);
      expect(stored).toMatchObject({
        gender: "PREFER_NOT_TO_SAY",
        availabilityStatus: "NOT_AVAILABLE",
        busyUntil: null,
        travelReadiness: "ALL_EGYPT",
      });
      expect(stored.availableFrom?.toISOString().slice(0, 10)).toBe(
        daysAhead(11),
      );
    });

    it("PATCH /v1/talents/me stores NOT_LOOKING as NOT_AVAILABLE with no date", async () => {
      const t = await makeTalent();
      const res = await as(t)
        .patch("/v1/talents/me", { availabilityStatus: "NOT_LOOKING" })
        .expect(200);
      expect(res.body).toMatchObject({
        availabilityStatus: "NOT_AVAILABLE",
        availableFrom: null,
        busyUntil: null,
      });
      expect((await row(t.talentId)).availabilityStatus).toBe("NOT_AVAILABLE");
    });

    it("PATCH /v1/talents/me/privacy stores APPLICATIONS_ONLY as HIDDEN", async () => {
      const t = await makeTalent();
      const res = await as(t)
        .patch("/v1/talents/me/privacy", { visibility: "APPLICATIONS_ONLY" })
        .expect(200);
      expect(res.body.visibility).toBe("HIDDEN");
      expect((await row(t.talentId)).visibility).toBe("HIDDEN");
    });

    it("reads a row the previous revision wrote with old values as mapped", async () => {
      const t = await makeTalent({
        gender: "OTHER",
        visibility: "APPLICATIONS_ONLY",
        availabilityStatus: "BUSY",
        busyUntil: new Date(`${daysAhead(5)}T00:00:00.000Z`),
        travelReadiness: "INTERNATIONAL",
        openToTravel: true,
      });
      const me = await as(t).get("/v1/talents/me").expect(200);
      expect(me.body).toMatchObject({
        gender: "PREFER_NOT_TO_SAY",
        visibility: "HIDDEN",
        availabilityStatus: "NOT_AVAILABLE",
        availableFrom: daysAhead(6),
        busyUntil: daysAhead(5),
        travelReadiness: "ALL_EGYPT",
      });
      // Listed for nobody, as HIDDEN.
      const producer = await makeProducer("live");
      expect(await searchIds(producer)).toEqual([]);
    });

    it("finds a PREFER_NOT_TO_SAY talent with an old app's gender=OTHER search", async () => {
      const t = await makeTalent({ gender: "PREFER_NOT_TO_SAY" });
      await makeTalent({ gender: "FEMALE" });
      const producer = await makeProducer();
      expect(await searchIds(producer, { gender: "OTHER" })).toEqual([
        t.talentId,
      ]);
      expect(
        await searchIds(producer, { gender: "PREFER_NOT_TO_SAY" }),
      ).toEqual([t.talentId]);
    });

    it("finds a mapped role with an old app's role feed gender=OTHER", async () => {
      const producer = await makeProducer();
      const legacy = await makeRole(producer.producerId, {
        gender: "NON_BINARY",
      });
      await makeRole(producer.producerId, { gender: "FEMALE" });
      const t = await makeTalent();
      const res = await as(t)
        .get("/v1/discover/roles?gender=OTHER&sort=NEWEST")
        .expect(200);
      expect((res.body.items as { id: string }[]).map((i) => i.id)).toEqual([
        legacy,
      ]);
      expect(res.body.items[0].gender).toBe("NON_BINARY");
    });
  });

  // ===========================================================================
  // New values on the profile
  // ===========================================================================

  describe("the new profile values", () => {
    it("401s PATCH /v1/talents/me and /privacy without a token", async () => {
      await request(server)
        .patch("/v1/talents/me")
        .send({ availabilityStatus: "LIMITED" })
        .expect(401);
      await request(server)
        .patch("/v1/talents/me/privacy")
        .send({ visibility: "VERIFIED_PRODUCERS" })
        .expect(401);
    });

    it.each(["LIMITED", "NOT_AVAILABLE"])(
      "round-trips %s with an availableFrom day, busyUntil the day before",
      async (availabilityStatus) => {
        const t = await makeTalent();
        const res = await as(t)
          .patch("/v1/talents/me", {
            availabilityStatus,
            availableFrom: daysAhead(20),
          })
          .expect(200);
        expect(res.body).toMatchObject({
          availabilityStatus,
          availableFrom: daysAhead(20),
          busyUntil: daysAhead(19),
        });
        const pub = await request(server)
          .get(`/v1/public/talents/${t.talentId}`)
          .expect(200);
        expect(pub.body).toMatchObject({
          availabilityStatus,
          availableFrom: daysAhead(20),
        });
        const opened = await as(t)
          .patch("/v1/talents/me", { availabilityStatus: "OPEN" })
          .expect(200);
        expect(opened.body).toMatchObject({
          availabilityStatus: "OPEN",
          availableFrom: null,
        });
      },
    );

    it.each([
      [
        "an availableFrom with OPEN",
        { availabilityStatus: "OPEN", availableFrom: daysAhead(5) },
        "availableFrom",
      ],
      [
        "an availableFrom of today",
        { availabilityStatus: "LIMITED", availableFrom: daysAhead(0) },
        "availableFrom",
      ],
      [
        "an availableFrom more than a year ahead",
        { availabilityStatus: "LIMITED", availableFrom: daysAhead(400) },
        "availableFrom",
      ],
      [
        "SELECTED_GOVERNORATES with an empty list",
        { travelReadiness: "SELECTED_GOVERNORATES", travelGovernorates: [] },
        "travelGovernorates",
      ],
      [
        "a governorate list with ALL_EGYPT",
        { travelReadiness: "ALL_EGYPT", travelGovernorates: ["Giza"] },
        "travelGovernorates",
      ],
      ["an unknown build", { build: "HUGE" }, "build"],
    ])("refuses %s with 400, writing nothing", async (_, body, field) => {
      const t = await makeTalent();
      const res = await as(t).patch("/v1/talents/me", body).expect(400);
      expect(res.body.code).toBe("VALIDATION_FAILED");
      expect(issuePaths(res.body)).toContain(field);
      expect(await row(t.talentId)).toMatchObject({
        availabilityStatus: "OPEN",
        availableFrom: null,
        travelReadiness: null,
        travelGovernorates: [],
        build: null,
      });
    });

    it("stores selected governorates, keeps them on a resend without the list, clears them with another readiness", async () => {
      const t = await makeTalent();
      const set = await as(t)
        .patch("/v1/talents/me", {
          travelReadiness: "SELECTED_GOVERNORATES",
          travelGovernorates: ["Alexandria", "Luxor"],
        })
        .expect(200);
      expect(set.body).toMatchObject({
        travelReadiness: "SELECTED_GOVERNORATES",
        travelGovernorates: ["Alexandria", "Luxor"],
        openToTravel: true,
      });
      // An old build re-sends the readiness it read, without the list.
      await as(t)
        .patch("/v1/talents/me", { travelReadiness: "SELECTED_GOVERNORATES" })
        .expect(200);
      expect((await row(t.talentId)).travelGovernorates).toEqual([
        "Alexandria",
        "Luxor",
      ]);
      const cleared = await as(t)
        .patch("/v1/talents/me", { travelReadiness: "OWN_GOVERNORATE" })
        .expect(200);
      expect(cleared.body).toMatchObject({
        travelReadiness: "OWN_GOVERNORATE",
        travelGovernorates: [],
        openToTravel: false,
      });
    });

    it("refuses SELECTED_GOVERNORATES without a list when none is stored", async () => {
      const t = await makeTalent();
      const res = await as(t)
        .patch("/v1/talents/me", { travelReadiness: "SELECTED_GOVERNORATES" })
        .expect(400);
      expect(res.body.code).toBe("VALIDATION_FAILED");
      expect(res.body.params.field).toBe("travelGovernorates");
      expect((await row(t.talentId)).travelReadiness).toBeNull();
    });

    it("round-trips the build and the new eye and hair colours", async () => {
      const t = await makeTalent();
      const res = await as(t)
        .patch("/v1/talents/me", {
          build: "BROAD",
          eyeColor: "BLACK",
          hairColor: "BALD",
        })
        .expect(200);
      expect(res.body).toMatchObject({
        build: "BROAD",
        eyeColor: "BLACK",
        hairColor: "BALD",
      });
    });
  });

  // ===========================================================================
  // VERIFIED_PRODUCERS — every path a producer reaches a profile by
  // ===========================================================================

  describe("a VERIFIED_PRODUCERS talent", () => {
    const verifiedOnly = () => makeTalent({ visibility: "VERIFIED_PRODUCERS" });

    it("is listed in search for a producer whose verification is live only", async () => {
      const t = await verifiedOnly();
      const open = await makeTalent({ visibility: "PUBLIC" });
      await makeTalent({ visibility: "HIDDEN" });
      expect(await searchIds(await makeProducer("live"))).toEqual(
        [t.talentId, open.talentId].sort(),
      );
      expect(await searchIds(await makeProducer("lapsed"))).toEqual([
        open.talentId,
      ]);
      expect(await searchIds(await makeProducer("never"))).toEqual([
        open.talentId,
      ]);
    });

    it("opens by id and by slug for a live verification only", async () => {
      const t = await verifiedOnly();
      const live = await makeProducer("live");
      await as(live).get(`/v1/talents/${t.talentId}`).expect(200);
      await as(live).get(`/v1/public/talents/by-slug/${t.slug}`).expect(200);
      for (const verification of ["lapsed", "never"] as const) {
        const producer = await makeProducer(verification);
        const byId = await as(producer)
          .get(`/v1/talents/${t.talentId}`)
          .expect(404);
        expect(byId.body.code).toBe("TALENT_PROFILE_UNAVAILABLE");
        const bySlug = await as(producer)
          .get(`/v1/public/talents/by-slug/${t.slug}`)
          .expect(404);
        expect(bySlug.body.code).toBe("NOT_FOUND");
      }
    });

    it("opens for any producer the talent applied to", async () => {
      const t = await verifiedOnly();
      const producer = await makeProducer("never");
      const roleId = await makeRole(producer.producerId);
      await apply(t.talentId, roleId);
      await as(producer).get(`/v1/talents/${t.talentId}`).expect(200);
    });

    it("shows its setting to the owner, and is closed to the public and other talent", async () => {
      const t = await verifiedOnly();
      const me = await as(t).get("/v1/talents/me").expect(200);
      expect(me.body.visibility).toBe("VERIFIED_PRODUCERS");
      await request(server).get(`/v1/public/talents/${t.talentId}`).expect(404);
      const other = await makeTalent();
      await as(other).get(`/v1/public/talents/${t.talentId}`).expect(404);
    });

    it("is saved and listed for a live verification only, and leaves the list when it lapses", async () => {
      const t = await verifiedOnly();
      const live = await makeProducer("live");
      await as(live).post(`/v1/talents/${t.talentId}/save`).expect(200);
      const listed = await as(live)
        .get("/v1/producers/me/saved-talent?limit=50")
        .expect(200);
      expect((listed.body.items as { id: string }[]).map((i) => i.id)).toEqual([
        t.talentId,
      ]);

      const lapsed = await makeProducer("lapsed");
      const refused = await as(lapsed)
        .post(`/v1/talents/${t.talentId}/save`)
        .expect(404);
      expect(refused.body.code).toBe("TALENT_PROFILE_UNAVAILABLE");

      await prisma.producerProfile.update({
        where: { id: live.producerId },
        data: { verificationExpiresAt: new Date(Date.now() - 1000) },
      });
      const after = await as(live)
        .get("/v1/producers/me/saved-talent?limit=50")
        .expect(200);
      expect(after.body.items).toEqual([]);
    });

    it("is invitable by a live verification only", async () => {
      const t = await verifiedOnly();
      const live = await makeProducer("live");
      const liveRole = await makeRole(live.producerId);
      const sheet = await as(live)
        .get(`/v1/invitations/roles?talentId=${t.talentId}`)
        .expect(200);
      expect(sheet.body.canInvite).toBe(true);
      await as(live)
        .post("/v1/invitations", { roleId: liveRole, talentId: t.talentId })
        .expect(201);

      const lapsed = await makeProducer("lapsed");
      const lapsedRole = await makeRole(lapsed.producerId);
      await as(lapsed)
        .post("/v1/invitations", { roleId: lapsedRole, talentId: t.talentId })
        .expect(404);
    });

    it("hears of a live-verified producer's roles only (role-match alerts)", async () => {
      const t = await verifiedOnly();
      const open = await makeTalent({ visibility: "PUBLIC" });
      const producer = await makeProducer("live");
      const repo = ctx.app.get(DiscoveryRepository);
      const ids = async (verified: boolean) =>
        (
          await repo.findMatchingTalentUsers(
            ["ACTOR"],
            50,
            producer.producerId,
            verified,
          )
        )
          .map((m) => m.talentId)
          .sort();
      expect(await ids(true)).toEqual([t.talentId, open.talentId].sort());
      expect(await ids(false)).toEqual([open.talentId]);
    });
  });

  describe("a HIDDEN talent", () => {
    it("may apply, and the producer then opens the profile", async () => {
      const t = await makeTalent({ visibility: "HIDDEN" });
      const producer = await makeProducer("live");
      const roleId = await makeRole(producer.producerId);
      await as(producer).get(`/v1/talents/${t.talentId}`).expect(404);
      await as(t).post(`/v1/roles/${roleId}/applications`, {}).expect(201);
      await as(producer).get(`/v1/talents/${t.talentId}`).expect(200);
      expect(await searchIds(producer)).toEqual([]);
    });
  });

  // ===========================================================================
  // Search filters
  // ===========================================================================

  describe("GET /v1/talents — look and level filters", () => {
    async function seed() {
      const a = await makeTalent({
        eyeColor: "BLACK",
        hairColor: "DARK_BROWN",
        build: "ATHLETIC",
        clothingSize: "M",
        skillsDetailed: [
          { skill: "انجليزي", level: "لغة أم" },
          { skill: "سواقة", level: "محترف" },
        ],
      });
      const b = await makeTalent({
        eyeColor: "BLACK",
        hairColor: "BALD",
        build: "SLIM",
        clothingSize: "S",
        gender: "MALE",
        skillsDetailed: [
          { skill: "انجليزي", level: "متوسط" },
          { skill: "سباحة", level: "هوبي" },
        ],
      });
      const c = await makeTalent({
        eyeColor: "BROWN",
        build: "ATHLETIC",
        skillsDetailed: [{ skill: "سباحة", level: "احترافي" }],
      });
      // Matches every look filter, but a minor without approved consent.
      await makeTalent({
        eyeColor: "BLACK",
        build: "ATHLETIC",
        isMinor: true,
        dob: new Date("2012-01-01T00:00:00.000Z"),
      });
      return { a: a.talentId, b: b.talentId, c: c.talentId };
    }

    it("applies each look filter alone", async () => {
      const { a, b, c } = await seed();
      const producer = await makeProducer();
      expect(await searchIds(producer, { eyeColor: "BLACK" })).toEqual(
        [a, b].sort(),
      );
      expect(await searchIds(producer, { hairColor: "BALD" })).toEqual([b]);
      expect(await searchIds(producer, { build: "ATHLETIC" })).toEqual(
        [a, c].sort(),
      );
      expect(await searchIds(producer, { clothingSize: "S" })).toEqual([b]);
      expect(await searchIds(producer, { build: "BROAD" })).toEqual([]);
    });

    it("applies each level filter as at least that rung, legacy levels ranked", async () => {
      const { a, b, c } = await seed();
      const producer = await makeProducer();
      expect(await searchIds(producer, { languageLevel: "بطلاقة" })).toEqual([
        a,
      ]);
      expect(await searchIds(producer, { languageLevel: "مبتدئ" })).toEqual(
        [a, b].sort(),
      );
      // هوبي ranks as the lowest rung, احترافي as the highest.
      expect(
        await searchIds(producer, { experienceLevel: "خبرة بسيطة" }),
      ).toEqual([b, c].sort());
      expect(await searchIds(producer, { experienceLevel: "متقدم" })).toEqual([
        c,
      ]);
      expect(await searchIds(producer, { licenceLevel: "معايا رخصة" })).toEqual(
        [a],
      );
      expect(await searchIds(producer, { stuntLevel: "من غير تأهيل" })).toEqual(
        [],
      );
    });

    it("ANDs the filters together and with the existing ones", async () => {
      const { a, b } = await seed();
      const producer = await makeProducer();
      expect(
        await searchIds(producer, { eyeColor: "BLACK", build: "ATHLETIC" }),
      ).toEqual([a]);
      expect(
        await searchIds(producer, {
          eyeColor: "BLACK",
          languageLevel: "مبتدئ",
          gender: "MALE",
        }),
      ).toEqual([b]);
      expect(
        await searchIds(producer, {
          eyeColor: "BLACK",
          languageLevel: "بطلاقة",
          experienceLevel: "خبرة بسيطة",
        }),
      ).toEqual([]);
    });

    it("refuses a legacy level or an unknown look value with 400", async () => {
      const producer = await makeProducer();
      for (const [key, value] of [
        ["experienceLevel", "هوبي"],
        ["languageLevel", "مؤهل"],
        ["eyeColor", "PURPLE"],
        ["build", "HUGE"],
      ]) {
        const res = await as(producer)
          .get(`/v1/talents?${new URLSearchParams({ [key]: value })}`)
          .expect(400);
        expect(res.body.code).toBe("VALIDATION_FAILED");
      }
    });
  });

  // ===========================================================================
  // Role criteria
  // ===========================================================================

  describe("role criteria", () => {
    async function draftProject(producer: Producer): Promise<string> {
      const project = await prisma.project.create({
        data: {
          producerId: producer.producerId,
          title: "Draft project",
          type: "FILM",
          description: "A long enough description to satisfy the schema.",
          city: "Cairo",
          governorate: "Cairo",
        },
      });
      return project.id;
    }

    it("stores every criterion on add, reads it back and clears it on PATCH", async () => {
      const producer = await makeProducer();
      const projectId = await draftProject(producer);
      const created = await as(producer)
        .post(`/v1/projects/${projectId}/roles`, { ...ROLE_BODY, ...CRITERIA })
        .expect(201);
      expect(created.body).toMatchObject(CRITERIA);
      const project = await as(producer)
        .get(`/v1/projects/${projectId}`)
        .expect(200);
      expect(project.body.roles[0]).toMatchObject(CRITERIA);

      const patched = await as(producer)
        .patch(`/v1/roles/${created.body.id}`, {
          eyeColor: null,
          languageLevel: "لغة أم",
        })
        .expect(200);
      expect(patched.body).toMatchObject({
        ...CRITERIA,
        eyeColor: null,
        languageLevel: "لغة أم",
      });
    });

    it("reads null criteria for a role that sets none", async () => {
      const producer = await makeProducer();
      const projectId = await draftProject(producer);
      const created = await as(producer)
        .post(`/v1/projects/${projectId}/roles`, ROLE_BODY)
        .expect(201);
      for (const key of Object.keys(CRITERIA)) {
        expect(created.body[key]).toBeNull();
      }
    });

    it.each([
      ["a legacy level", { experienceLevel: "احترافي" }, "experienceLevel"],
      ["another scale's level", { stuntLevel: "بطلاقة" }, "stuntLevel"],
      ["an unknown eye colour", { eyeColor: "PURPLE" }, "eyeColor"],
      [
        "a role gender outside MALE / FEMALE",
        { gender: "NON_BINARY" },
        "gender",
      ],
    ])("refuses %s with 400", async (_, patch, field) => {
      const producer = await makeProducer();
      const projectId = await draftProject(producer);
      const res = await as(producer)
        .post(`/v1/projects/${projectId}/roles`, { ...ROLE_BODY, ...patch })
        .expect(400);
      expect(issuePaths(res.body)).toContain(field);
      const roleId = await makeRole(producer.producerId);
      if (field !== "gender") {
        const patched = await as(producer)
          .patch(`/v1/roles/${roleId}`, patch)
          .expect(400);
        expect(issuePaths(patched.body)).toContain(field);
      }
    });

    it("401s without a token and refuses another producer's role", async () => {
      const owner = await makeProducer();
      const roleId = await makeRole(owner.producerId);
      await request(server)
        .patch(`/v1/roles/${roleId}`)
        .send({ eyeColor: "BLACK" })
        .expect(401);
      const other = await makeProducer();
      const res = await as(other).patch(`/v1/roles/${roleId}`, {
        eyeColor: "BLACK",
      });
      expect([403, 404]).toContain(res.status);
      const stored = await prisma.role.findUniqueOrThrow({
        where: { id: roleId },
      });
      expect(stored.eyeColor).toBeNull();
    });

    it("sends a live project back to review when a criterion changes", async () => {
      const producer = await makeProducer();
      const roleId = await makeRole(producer.producerId);
      await as(producer)
        .patch(`/v1/roles/${roleId}`, { licenceLevel: "معايا رخصة" })
        .expect(200);
      const role = await prisma.role.findUniqueOrThrow({
        where: { id: roleId },
        include: { project: true },
      });
      expect(role.licenceLevel).toBe("معايا رخصة");
      expect(role.project.status).toBe("PENDING_REVIEW");
    });

    it("shows the criteria in the role feed and scores the talent against them", async () => {
      const producer = await makeProducer();
      const fits = await makeRole(producer.producerId, {
        eyeColor: "BLACK",
        languageLevel: "بطلاقة",
      });
      const t = await makeTalent({
        eyeColor: "BLACK",
        skillsDetailed: [{ skill: "انجليزي", level: "لغة أم" }],
      });
      const res = await as(t).get("/v1/discover/roles?sort=MATCH").expect(200);
      const item = (res.body.items as { id: string }[]).find(
        (i) => i.id === fits,
      ) as Record<string, unknown>;
      expect(item).toMatchObject({
        eyeColor: "BLACK",
        languageLevel: "بطلاقة",
        build: null,
      });
      expect(typeof item.matchPct).toBe("number");

      const off = await makeTalent({
        eyeColor: "BROWN",
        skillsDetailed: [{ skill: "انجليزي", level: "متوسط" }],
      });
      const offRes = await as(off)
        .get("/v1/discover/roles?sort=MATCH")
        .expect(200);
      const offItem = (offRes.body.items as Record<string, unknown>[]).find(
        (i) => i.id === fits,
      ) as Record<string, number>;
      expect(offItem.matchPct).toBeLessThan(item.matchPct as number);
    });
  });
});
