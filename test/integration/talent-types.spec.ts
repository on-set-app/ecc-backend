// =============================================================================
// Round 4 set 3 (decisions 1 and 5) — talent types → 9, end to end against a
// real Postgres:
//   - VOICE_OVER and the modeling kinds round-trip through the profile API;
//   - the one-time prompts: owner only, dismissed for good (204, idempotent),
//     400 for an unknown prompt, answered for good by a categories PATCH;
//   - MODEL means "any modeling type" in the discover filter, producer talent
//     search, ROLE_MATCHED fan-out and saved-search alerts, and a specific
//     kind still reaches talents on MODEL.
// =============================================================================
import request from "supertest";
import type { Server } from "node:http";

import type { Prisma } from "@prisma/client";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { ProjectModerationService } from "../../src/modules/project/project-moderation.service";
import { SavedSearchAlertService } from "../../src/modules/saved-search/saved-search-alert.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

type Category = Prisma.TalentProfileCreateInput["categories"];
type RoleCategory = Prisma.RoleCreateInput["category"];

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

const ME = "/v1/talents/me";
const MINUTE = 60_000;
const FLAGGED_AT = new Date("2026-12-16T10:00:00.000Z");

describe("integration — talent types → 9 (round 4 set 3)", () => {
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

  // ===========================================================================
  // Fixtures
  // ===========================================================================

  function nextPhone(): string {
    phoneSeq += 1;
    return `+2013${String(phoneSeq).padStart(8, "0")}`;
  }

  async function makeTalent(
    data: Partial<Prisma.TalentProfileUncheckedCreateInput> & {
      categories?: Category;
    } = {},
  ): Promise<TalentActor> {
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
    const token = (await tokens.issuePair({ userId: user.id, role: "TALENT" }))
      .accessToken;
    return { userId: user.id, token, talentId: talent.id };
  }

  async function makeProducer(): Promise<ProducerActor> {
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
        companyName: "Mizan",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified: true,
        canSearchTalent: true,
      },
    });
    const token = (
      await tokens.issuePair({ userId: user.id, role: "PRODUCER" })
    ).accessToken;
    return { userId: user.id, token, producerId: producer.id };
  }

  async function makeAdmin(): Promise<string> {
    const user = await prisma.user.create({
      data: { phone: nextPhone(), role: "ADMIN", roleConfirmedAt: new Date() },
    });
    return user.id;
  }

  /** A project with one open role (gender-open) per category. */
  async function makeProject(
    producer: ProducerActor,
    categories: readonly RoleCategory[],
    status: "PUBLISHED" | "PENDING_REVIEW" = "PUBLISHED",
  ): Promise<{ projectId: string; roleIds: Map<RoleCategory, string> }> {
    const project = await prisma.project.create({
      data: {
        producerId: producer.producerId,
        title: "Lookbook",
        type: "COMMERCIAL",
        description: "A long enough description to satisfy the schema.",
        city: "Cairo",
        governorate: "Cairo",
        status,
        ...(status === "PENDING_REVIEW"
          ? {
              submittedAt: new Date(),
              applyDeadline: new Date(Date.now() + 14 * 86_400_000),
            }
          : { firstPublishedAt: new Date() }),
      },
    });
    const roleIds = new Map<RoleCategory, string>();
    for (const category of categories) {
      const role = await prisma.role.create({
        data: {
          projectId: project.id,
          title: `Role ${category}`,
          headcount: 1,
          category,
          categories: [category],
          requiredSkills: [],
          dialects: [],
          payStatus: "PAID",
          payAmountEgp: 5000,
          description: "A role description long enough.",
        },
      });
      roleIds.set(category, role.id);
    }
    return { projectId: project.id, roleIds };
  }

  function as(actor: Actor | null) {
    const auth = (r: request.Test) =>
      actor ? r.set("Authorization", `Bearer ${actor.token}`) : r;
    return {
      get: (path: string) => auth(request(server).get(path)),
      patch: (path: string, body: object) =>
        auth(request(server).patch(path).send(body)),
      post: (path: string, body: object = {}) =>
        auth(request(server).post(path).send(body)),
    };
  }

  const dismiss = (actor: Actor, prompt: string) =>
    as(actor).post(`${ME}/prompts/${prompt}/dismiss`);

  // ===========================================================================
  // Values
  // ===========================================================================

  it("stores VOICE_OVER and the modeling kinds as sent, legacy values coerced", async () => {
    const talent = await makeTalent();
    const res = await as(talent)
      .patch(ME, {
        categories: ["VOICE_OVER", "FASHION_MODEL", "PARTS_MODEL", "DANCER"],
      })
      .expect(200);
    expect(res.body.categories).toEqual([
      "VOICE_OVER",
      "FASHION_MODEL",
      "PARTS_MODEL",
      "COMMERCIAL_TALENT",
    ]);
    const row = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: talent.talentId },
    });
    expect(row.categories).toEqual(res.body.categories);
  });

  // The five types (decision 2026-12-22): a build that shows the five sends
  // ACTOR back for a talent stored as EXTRA, and the old answer stays.
  it("keeps a stored EXTRA while the talent keeps Actor, and drops it with Actor", async () => {
    const talent = await makeTalent({ categories: ["EXTRA"] });
    const kept = await as(talent)
      .patch(ME, { categories: ["ACTOR"] })
      .expect(200);
    expect(kept.body.categories).toEqual(["ACTOR", "EXTRA"]);

    const dropped = await as(talent)
      .patch(ME, { categories: ["MODEL"] })
      .expect(200);
    expect(dropped.body.categories).toEqual(["MODEL"]);
    const row = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: talent.talentId },
    });
    expect(row.categories).toEqual(["MODEL"]);
  });

  it("still takes the nine from a build that knows them, EXTRA and MODEL included", async () => {
    const talent = await makeTalent();
    const res = await as(talent)
      .patch(ME, { categories: ["EXTRA", "MODEL", "FITNESS_MODEL"] })
      .expect(200);
    expect(res.body.categories).toEqual(["EXTRA", "MODEL", "FITNESS_MODEL"]);
  });

  // ===========================================================================
  // One-time prompts (§1.3)
  // ===========================================================================

  describe("prompts", () => {
    it("lists pending prompts on the owner view only", async () => {
      const talent = await makeTalent({
        categories: ["MODEL", "ACTOR"],
        voiceActingBackFlaggedAt: FLAGGED_AT,
      });
      const producer = await makeProducer();

      const me = await as(talent).get(ME).expect(200);
      expect(me.body.pendingPrompts).toEqual([
        "MODELING_KIND",
        "VOICE_ACTING_BACK",
      ]);

      const casting = await as(producer)
        .get(`/v1/talents/${talent.talentId}`)
        .expect(200);
      expect(casting.body).not.toHaveProperty("pendingPrompts");
      const anonymous = await as(null)
        .get(`/v1/talents/${talent.talentId}`)
        .expect(200);
      expect(anonymous.body).not.toHaveProperty("pendingPrompts");
    });

    it("has none for a talent with neither MODEL nor the flag", async () => {
      const talent = await makeTalent({ categories: ["EXTRA"] });
      const me = await as(talent).get(ME).expect(200);
      expect(me.body.pendingPrompts).toEqual([]);
    });

    it("dismisses for good: 204, idempotent, stored server-side", async () => {
      const talent = await makeTalent({
        categories: ["MODEL"],
        voiceActingBackFlaggedAt: FLAGGED_AT,
      });

      const first = await dismiss(talent, "MODELING_KIND").expect(204);
      expect(first.body).toEqual({});
      await dismiss(talent, "MODELING_KIND").expect(204);

      const row = await prisma.talentProfile.findUniqueOrThrow({
        where: { id: talent.talentId },
      });
      expect(row.dismissedPrompts).toEqual(["MODELING_KIND"]);
      const me = await as(talent).get(ME).expect(200);
      expect(me.body.pendingPrompts).toEqual(["VOICE_ACTING_BACK"]);

      await dismiss(talent, "VOICE_ACTING_BACK").expect(204);
      const after = await as(talent).get(ME).expect(200);
      expect(after.body.pendingPrompts).toEqual([]);
      // A dismissed MODELING_KIND does not come back on a later edit.
      const edited = await as(talent)
        .patch(ME, { bio: "Runway and print." })
        .expect(200);
      expect(edited.body.pendingPrompts).toEqual([]);
    });

    it("answers 400 VALIDATION_FAILED for an unknown prompt", async () => {
      const talent = await makeTalent();
      const res = await dismiss(talent, "SOMETHING_ELSE").expect(400);
      expect(res.body.code).toBe("VALIDATION_FAILED");
      await dismiss(talent, "modeling_kind").expect(400);
      const row = await prisma.talentProfile.findUniqueOrThrow({
        where: { id: talent.talentId },
      });
      expect(row.dismissedPrompts).toEqual([]);
    });

    it("is for talents only, and 404s without a profile", async () => {
      const producer = await makeProducer();
      await dismiss(producer, "MODELING_KIND").expect(403);
      await request(server)
        .post(`${ME}/prompts/MODELING_KIND/dismiss`)
        .expect(401);

      const user = await prisma.user.create({
        data: {
          phone: nextPhone(),
          role: "TALENT",
          roleConfirmedAt: new Date(),
        },
      });
      const token = (
        await tokens.issuePair({ userId: user.id, role: "TALENT" })
      ).accessToken;
      const res = await dismiss({ userId: user.id, token }, "MODELING_KIND");
      expect(res.status).toBe(404);
    });

    const storedPrompts = async (talent: TalentActor) =>
      (
        await prisma.talentProfile.findUniqueOrThrow({
          where: { id: talent.talentId },
        })
      ).dismissedPrompts;

    it("records MODELING_KIND once answered, and never asks it again", async () => {
      const talent = await makeTalent({ categories: ["MODEL", "ACTOR"] });
      const answered = await as(talent)
        .patch(ME, { categories: ["FASHION_MODEL", "ACTOR"] })
        .expect(200);
      expect(answered.body.pendingPrompts).toEqual([]);
      expect(await storedPrompts(talent)).toEqual(["MODELING_KIND"]);

      // An older build re-saves MODEL: the prompt stays answered.
      const resaved = await as(talent)
        .patch(ME, { categories: ["MODEL", "ACTOR"] })
        .expect(200);
      expect(resaved.body.categories).toEqual(["MODEL", "ACTOR"]);
      expect(resaved.body.pendingPrompts).toEqual([]);
      expect(await storedPrompts(talent)).toEqual(["MODELING_KIND"]);
    });

    it("records VOICE_ACTING_BACK once answered, even if re-saved without VOICE_OVER", async () => {
      const talent = await makeTalent({
        categories: ["ACTOR"],
        voiceActingBackFlaggedAt: FLAGGED_AT,
      });
      const answered = await as(talent)
        .patch(ME, { categories: ["ACTOR", "VOICE_OVER"] })
        .expect(200);
      expect(answered.body.pendingPrompts).toEqual([]);
      expect(await storedPrompts(talent)).toEqual(["VOICE_ACTING_BACK"]);

      // A set-2 build re-saves the categories without VOICE_OVER.
      const resaved = await as(talent)
        .patch(ME, { categories: ["ACTOR"] })
        .expect(200);
      expect(resaved.body.pendingPrompts).toEqual([]);
      const me = await as(talent).get(ME).expect(200);
      expect(me.body.pendingPrompts).toEqual([]);
      expect(await storedPrompts(talent)).toEqual(["VOICE_ACTING_BACK"]);
    });

    it("records both when one PATCH answers both", async () => {
      const talent = await makeTalent({
        categories: ["MODEL", "ACTOR"],
        voiceActingBackFlaggedAt: FLAGGED_AT,
      });
      const res = await as(talent)
        .patch(ME, {
          categories: ["FASHION_MODEL", "BEAUTY_MODEL", "ACTOR", "VOICE_OVER"],
        })
        .expect(200);
      expect(res.body.pendingPrompts).toEqual([]);
      expect(res.body.categories).toEqual([
        "FASHION_MODEL",
        "BEAUTY_MODEL",
        "ACTOR",
        "VOICE_OVER",
      ]);
      expect(await storedPrompts(talent)).toEqual([
        "MODELING_KIND",
        "VOICE_ACTING_BACK",
      ]);

      const resaved = await as(talent)
        .patch(ME, { categories: ["MODEL"] })
        .expect(200);
      expect(resaved.body.pendingPrompts).toEqual([]);
    });
  });

  // ===========================================================================
  // Matching (§1.2)
  // ===========================================================================

  // The five types (decision 2026-12-22): every modeling value reads as
  // Model, and EXTRA as ACTOR, on both sides.
  describe("the five types when matching", () => {
    it("filters the discover feed by the five-type reading", async () => {
      const talent = await makeTalent({ categories: ["ACTOR"] });
      const producer = await makeProducer();
      const { roleIds } = await makeProject(producer, [
        "MODEL",
        "FASHION_MODEL",
        "BEAUTY_MODEL",
        "ACTOR",
        "EXTRA",
        "VOICE_OVER",
      ]);
      const feed = async (category: string) => {
        const res = await as(talent)
          .get(`/v1/discover/roles?category=${category}`)
          .expect(200);
        return (res.body.items as Array<{ id: string }>)
          .map((item) => item.id)
          .sort();
      };
      const ids = (...cats: RoleCategory[]) =>
        cats.map((c) => roleIds.get(c)!).sort();

      const models = ids("MODEL", "FASHION_MODEL", "BEAUTY_MODEL");
      expect(await feed("MODEL")).toEqual(models);
      // A kind filter (older builds) reads as Model too.
      expect(await feed("FASHION_MODEL")).toEqual(models);
      expect(await feed("PARTS_MODEL")).toEqual(models);
      expect(await feed("ACTOR")).toEqual(ids("ACTOR", "EXTRA"));
      expect(await feed("EXTRA")).toEqual(ids("ACTOR", "EXTRA"));
      expect(await feed("VOICE_OVER")).toEqual(ids("VOICE_OVER"));
    });

    it("searches talent by the five-type reading", async () => {
      const producer = await makeProducer();
      const legacy = await makeTalent({ categories: ["MODEL"] });
      const fashion = await makeTalent({ categories: ["FASHION_MODEL"] });
      const beauty = await makeTalent({
        categories: ["BEAUTY_MODEL", "ACTOR"],
      });
      const actor = await makeTalent({ categories: ["ACTOR"] });
      const extra = await makeTalent({ categories: ["EXTRA"] });
      const voice = await makeTalent({ categories: ["VOICE_OVER"] });
      const search = async (category: string) => {
        const res = await as(producer)
          .get(`/v1/talents?category=${category}`)
          .expect(200);
        return (res.body.items as Array<{ id: string }>)
          .map((item) => item.id)
          .sort();
      };
      const ids = (...actors: TalentActor[]) =>
        actors.map((a) => a.talentId).sort();

      const models = ids(legacy, fashion, beauty);
      expect(await search("MODEL")).toEqual(models);
      expect(await search("BEAUTY_MODEL")).toEqual(models);
      const actors = ids(beauty, actor, extra);
      expect(await search("ACTOR")).toEqual(actors);
      expect(await search("EXTRA")).toEqual(actors);
      expect(await search("VOICE_OVER")).toEqual(ids(voice));
    });

    it("sends ROLE_MATCHED by the shared rule on approval", async () => {
      const producer = await makeProducer();
      const admin = await makeAdmin();
      const fashion = await makeTalent({ categories: ["FASHION_MODEL"] });
      const legacy = await makeTalent({ categories: ["MODEL"] });
      const parts = await makeTalent({ categories: ["PARTS_MODEL"] });
      const actor = await makeTalent({ categories: ["ACTOR"] });
      const anyKind = await makeProject(producer, ["MODEL"], "PENDING_REVIEW");
      const beautyOnly = await makeProject(
        producer,
        ["BEAUTY_MODEL"],
        "PENDING_REVIEW",
      );
      const extraOnly = await makeProject(
        producer,
        ["EXTRA"],
        "PENDING_REVIEW",
      );

      const moderation = ctx.app.get(ProjectModerationService);
      await moderation.approve(anyKind.projectId, admin);
      await moderation.approve(beautyOnly.projectId, admin);
      await moderation.approve(extraOnly.projectId, admin);

      const alerted = async (talent: TalentActor) =>
        (
          await prisma.notification.findMany({
            where: { userId: talent.userId, type: "ROLE_MATCHED" },
            orderBy: { createdAt: "asc" },
          })
        ).map((n) => n.subjectId);
      // The notification's subject is the role it deep-links to. Every
      // modeling role reaches every modeling talent; the Extra role reaches
      // the Actor talent.
      const modelRole = anyKind.roleIds.get("MODEL");
      const beautyRole = beautyOnly.roleIds.get("BEAUTY_MODEL");
      const extraRole = extraOnly.roleIds.get("EXTRA");
      expect(await alerted(fashion)).toEqual([modelRole, beautyRole]);
      expect(await alerted(parts)).toEqual([modelRole, beautyRole]);
      expect(await alerted(legacy)).toEqual([modelRole, beautyRole]);
      expect(await alerted(actor)).toEqual([extraRole]);
    });

    it("counts every modeling role for a saved search on one kind", async () => {
      const talent = await makeTalent({ categories: ["ACTOR"] });
      const producer = await makeProducer();
      const admin = await makeAdmin();
      const search = await prisma.savedSearch.create({
        data: {
          talentId: talent.talentId,
          name: "Fitness",
          filters: { category: "FITNESS_MODEL" },
          frequency: "INSTANT",
          createdAt: new Date(Date.now() - 30 * MINUTE),
        },
      });
      const live = await makeProject(
        producer,
        ["MODEL", "FITNESS_MODEL", "PARTS_MODEL", "ACTOR"],
        "PENDING_REVIEW",
      );
      await ctx.app
        .get(ProjectModerationService)
        .approve(live.projectId, admin);

      const later = new Date(Date.now() + 2 * MINUTE);
      const sweep = await ctx.app
        .get(SavedSearchAlertService)
        .sweep("INSTANT", later);
      expect(sweep.notified).toBe(1);
      const row = await prisma.savedSearch.findUniqueOrThrow({
        where: { id: search.id },
      });
      // MODEL, FITNESS_MODEL and PARTS_MODEL all read as Model.
      expect(row.newMatchCount).toBe(3);
    });
  });
});
