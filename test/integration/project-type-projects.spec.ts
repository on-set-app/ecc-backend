// =============================================================================
// Round 4 set 3 — projects on project type keys, over HTTP against a real
// Postgres (contract §3.3): create / update with typeKey, the legacy type and
// both; PROJECT_TYPE_INVALID; the set-2 no-op rule; a live type change goes
// back to review; and the key on every view (project, admin review, admin
// activity, credits, productions).
// =============================================================================
import request from "supertest";

import { ActivityFeed, ProjectView } from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import {
  clearProjectTypePeople,
  projectTypeActors,
  resetProjectTypeTaxonomy,
  seedProjectTypeGroup,
  type Actor,
  type ProjectTypeActors,
} from "../helpers/project-types";
import { createTestApp, type TestApp } from "../helpers/test-app";

const PROJECT_BODY = {
  title: "Project type keys",
  description: "A long enough description to satisfy the schema.",
  city: "Cairo",
  governorate: "Cairo",
  shootStart: "2027-04-15T00:00:00.000Z",
  shootEnd: "2027-04-30T00:00:00.000Z",
  applyDeadline: "2027-04-10T00:00:00.000Z",
} as const;

const ROLE_BODY = {
  title: "Lead role",
  headcount: 1,
  gender: "MALE",
  ageMin: 25,
  ageMax: 40,
  category: "ACTOR",
  requiredSkills: [],
  dialects: [],
  payStatus: "PAID",
  payAmountEgp: 50000,
  description: "A meaty lead role with several primary scenes.",
} as const;

describe("integration — projects on project type keys", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let actors: ProjectTypeActors;
  let admin: Actor;
  let producer: Actor & { producerId: string };

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    actors = projectTypeActors(prisma, ctx.app.get(TokenService), "+2010968");
  });

  afterAll(async () => {
    await clearProjectTypePeople(prisma);
    await resetProjectTypeTaxonomy(prisma);
    await ctx.close();
  });

  beforeEach(async () => {
    await ctx.app.get(RedisService).getClient().flushdb();
    await clearProjectTypePeople(prisma);
    await resetProjectTypeTaxonomy(prisma);
    admin = await actors.admin();
    producer = await actors.producer();
    // A finer key that stands for TV, an archived one, and an archived group.
    await adminCall("post", `/groups/${seedProjectTypeGroup().id}/types`)
      .send({
        label: { ar: "برنامج حواري", en: "Talk show" },
        legacyType: "TV",
      })
      .expect(201);
    await adminCall("post", `/groups/${seedProjectTypeGroup().id}/types`)
      .send({ label: { ar: "مسلسل", en: "Series" }, legacyType: "TV" })
      .expect(201);
    await adminCall("patch", `/types/${await typeId("SERIES")}`)
      .send({ archived: true })
      .expect(200);
    const oldGroup = await adminCall("post", "/groups")
      .send({ name: { ar: "قديم", en: "Old" } })
      .expect(201);
    const oldGroupId = (oldGroup.body.groups as { id: string }[]).at(-1)!.id;
    await adminCall("post", `/groups/${oldGroupId}/types`)
      .send({ label: { ar: "وثائقي", en: "Documentary" }, legacyType: "FILM" })
      .expect(201);
    await adminCall("patch", `/groups/${oldGroupId}`)
      .send({ archived: true })
      .expect(200);
  });

  const http = () => request(ctx.app.getHttpServer());
  function adminCall(method: "get" | "post" | "patch", path: string) {
    return http()
      [method](`/v1/admin/project-types${path}`)
      .set("Authorization", `Bearer ${admin.token}`);
  }
  const asProducer = (method: "get" | "post" | "patch", path: string) =>
    http()[method](path).set("Authorization", `Bearer ${producer.token}`);
  const asAdmin = (method: "get" | "post", path: string) =>
    http()[method](path).set("Authorization", `Bearer ${admin.token}`);
  async function typeId(key: string): Promise<string> {
    return (await prisma.projectTypeEntry.findUniqueOrThrow({ where: { key } }))
      .id;
  }
  const create = (fields: object) =>
    asProducer("post", "/v1/projects").send({ ...PROJECT_BODY, ...fields });
  const patch = (projectId: string, fields: object) =>
    asProducer("patch", `/v1/projects/${projectId}`).send(fields);
  const stored = (id: string) =>
    prisma.project.findUniqueOrThrow({
      where: { id },
      select: { type: true, typeKey: true, status: true },
    });

  async function liveProject(typeKey: string): Promise<string> {
    const project = await create({ typeKey }).expect(201);
    const projectId = project.body.id as string;
    await asProducer("post", `/v1/projects/${projectId}/roles`)
      .send(ROLE_BODY)
      .expect(201);
    await asProducer("post", `/v1/projects/${projectId}/submit`).expect(201);
    await asAdmin("post", `/v1/admin/projects/${projectId}/approve`).expect(
      200,
    );
    return projectId;
  }

  describe("create", () => {
    it.each([
      ["a seeded key", { typeKey: "TV" }, { typeKey: "TV", type: "TV" }],
      [
        "a finer key (type = its legacyType)",
        { typeKey: "TALK_SHOW" },
        { typeKey: "TALK_SHOW", type: "TV" },
      ],
      [
        "the legacy type (mapped)",
        { type: "SHORT_FILM" },
        { typeKey: "SHORT_FILM", type: "SHORT_FILM" },
      ],
      [
        "typeKey when both come (typeKey wins)",
        { typeKey: "TALK_SHOW", type: "FILM" },
        { typeKey: "TALK_SHOW", type: "TV" },
      ],
    ])("stores %s", async (_label, fields, expected) => {
      const res = await create(fields).expect(201);

      expect(ProjectView.parse(res.body)).toMatchObject(expected);
      expect(await stored(res.body.id)).toMatchObject(expected);
      const read = await asProducer("get", `/v1/projects/${res.body.id}`);
      expect(read.body).toMatchObject(expected);
    });

    it("refuses neither with 400 VALIDATION_FAILED", async () => {
      const res = await create({}).expect(400);
      expect(res.body.code).toBe("VALIDATION_FAILED");
    });

    it.each([
      ["an unknown key", "PODCAST", false],
      ["an archived key", "SERIES", true],
      ["a key in an archived group", "DOCUMENTARY", true],
    ])(
      "refuses %s with 400 PROJECT_TYPE_INVALID",
      async (_label, typeKey, archived) => {
        const res = await create({ typeKey }).expect(400);
        expect(res.body).toMatchObject({
          code: "PROJECT_TYPE_INVALID",
          params: { typeKey, archived },
        });
      },
    );

    it("takes a set-2 legacy type even when its mapped key is archived", async () => {
      await adminCall("patch", `/types/${await typeId("SOCIAL")}`)
        .send({ archived: true })
        .expect(200);

      const res = await create({ type: "SOCIAL" }).expect(201);
      expect(res.body).toMatchObject({ type: "SOCIAL", typeKey: "SOCIAL" });
    });
  });

  describe("update (draft)", () => {
    it("never lets a set-2 echo of the legacy value overwrite a finer key", async () => {
      const { body } = await create({ typeKey: "TALK_SHOW" }).expect(201);

      const echo = await patch(body.id, { type: "TV", title: "Renamed" });
      expect(echo.status).toBe(200);
      expect(echo.body).toMatchObject({
        title: "Renamed",
        type: "TV",
        typeKey: "TALK_SHOW",
      });
    });

    it("maps a different legacy type; typeKey wins when both come", async () => {
      const { body } = await create({ typeKey: "TALK_SHOW" }).expect(201);

      const legacy = await patch(body.id, { type: "EVENT" }).expect(200);
      expect(legacy.body).toMatchObject({ type: "EVENT", typeKey: "EVENT" });

      const both = await patch(body.id, {
        typeKey: "TALK_SHOW",
        type: "FILM",
      }).expect(200);
      expect(both.body).toMatchObject({ type: "TV", typeKey: "TALK_SHOW" });
      expect(await stored(body.id)).toMatchObject({
        type: "TV",
        typeKey: "TALK_SHOW",
      });
    });

    it("checks a key only when it changes: an archived type stays editable", async () => {
      const { body } = await create({ typeKey: "TALK_SHOW" }).expect(201);
      await adminCall("patch", `/types/${await typeId("TALK_SHOW")}`)
        .send({ archived: true })
        .expect(200);

      await patch(body.id, { title: "Still editable" }).expect(200);
      await patch(body.id, { typeKey: "TALK_SHOW" }).expect(200);
      const moved = await patch(body.id, { typeKey: "SERIES" }).expect(400);
      expect(moved.body).toMatchObject({
        code: "PROJECT_TYPE_INVALID",
        params: { typeKey: "SERIES", archived: true },
      });
      const unknown = await patch(body.id, { typeKey: "PODCAST" }).expect(400);
      expect(unknown.body.params).toEqual({
        typeKey: "PODCAST",
        archived: false,
      });
      expect(await stored(body.id)).toMatchObject({ typeKey: "TALK_SHOW" });
    });
  });

  describe("update (live)", () => {
    it("sends a key change back to review, with the change in the admin diff", async () => {
      const projectId = await liveProject("TV");

      const res = await patch(projectId, { typeKey: "TALK_SHOW" }).expect(200);

      expect(res.body).toMatchObject({
        status: "PENDING_REVIEW",
        type: "TV",
        typeKey: "TALK_SHOW",
      });
      const review = await asAdmin(
        "get",
        `/v1/admin/projects/${projectId}`,
      ).expect(200);
      expect(review.body.project.typeKey).toBe("TALK_SHOW");
      expect(review.body.review.changes).toContainEqual({
        field: "typeKey",
        before: "TV",
        after: "TALK_SHOW",
      });
      const queue = await asAdmin("get", "/v1/admin/projects").expect(200);
      expect(
        (queue.body as { id: string; typeKey: string }[]).find(
          (item) => item.id === projectId,
        )?.typeKey,
      ).toBe("TALK_SHOW");
    });

    it("diffs a sibling-key move against an approval from before keys existed", async () => {
      const projectId = await liveProject("TV");
      // An approval written before round 4 set 3 has no typeKey.
      await prisma.$executeRaw`
        UPDATE "Project"
        SET "approvedSnapshot" = "approvedSnapshot" #- '{fields,typeKey}'
        WHERE "id" = ${projectId}`;

      await patch(projectId, { typeKey: "TALK_SHOW" }).expect(200);

      const review = await asAdmin(
        "get",
        `/v1/admin/projects/${projectId}`,
      ).expect(200);
      expect(review.body.review.changes).toEqual([
        { field: "typeKey", before: "TV", after: "TALK_SHOW" },
      ]);
    });

    it("keeps a live project live on a set-2 echo of its legacy value", async () => {
      const projectId = await liveProject("TALK_SHOW");

      const res = await patch(projectId, { type: "TV" }).expect(200);
      expect(res.body).toMatchObject({
        status: "PUBLISHED",
        typeKey: "TALK_SHOW",
      });
    });

    it("carries the key on the admin activity feed", async () => {
      const projectId = await liveProject("TALK_SHOW");

      const feed = ActivityFeed.parse(
        (await asAdmin("get", "/v1/admin/metrics/activity?limit=100")).body,
      );
      const projectItems = feed.items.filter((item) =>
        item.id.endsWith(projectId),
      );
      expect(projectItems.length).toBeGreaterThan(0);
      for (const item of projectItems) {
        expect(item).toMatchObject({ tag: "TV", typeKey: "TALK_SHOW" });
      }
      const others = feed.items.filter((item) => !item.id.endsWith(projectId));
      for (const item of others) expect(item.typeKey).toBeNull();
    });
  });

  describe("credits and productions", () => {
    it("carry projectTypeKey next to projectType", async () => {
      const talent = await actors.talent();
      const { roleId } = await actors.project(producer.producerId, {
        typeKey: "TALK_SHOW",
        title: "Night talk",
      });
      await actors.credit(roleId, producer.producerId, talent.talentId);

      const credits = await http()
        .get(`/v1/public/talents/${talent.talentId}/credits`)
        .expect(200);
      expect(credits.body.items[0]).toMatchObject({
        projectType: "TV",
        projectTypeKey: "TALK_SHOW",
      });
      const profile = await http()
        .get(`/v1/public/talents/${talent.talentId}`)
        .expect(200);
      expect(profile.body.credits[0]).toMatchObject({
        projectType: "TV",
        projectTypeKey: "TALK_SHOW",
      });

      const productions = await http()
        .get(`/v1/public/producers/${producer.producerId}`)
        .expect(200);
      expect(productions.body.productions[0]).toMatchObject({
        projectType: "TV",
        projectTypeKey: "TALK_SHOW",
      });
    });
  });
});
