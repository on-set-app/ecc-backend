// =============================================================================
// Round 4 set 3 — admin CRUD of the project type list against a real Postgres
// (contract §3.2): every route, its 404 / 409 / 400s, auth, the revision bump,
// the audit rows, a legacy value change that retypes projects, and usage.
// =============================================================================
import request from "supertest";

import {
  ProjectTypeTaxonomyView,
  type ProjectTypeTaxonomyView as TaxonomyView,
} from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import {
  clearProjectTypePeople,
  projectTypeActors,
  resetProjectTypeTaxonomy,
  seedProjectType,
  seedProjectTypeGroup,
  type ProjectTypeActors,
} from "../helpers/project-types";
import { createTestApp, type TestApp } from "../helpers/test-app";

const BASE = "/v1/admin/project-types";
const LABEL = { ar: "برنامج حواري", en: "Talk show" } as const;

describe("integration — project types admin", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let actors: ProjectTypeActors;
  let token: string;
  let base: number;

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    actors = projectTypeActors(prisma, ctx.app.get(TokenService), "+2010967");
  });

  afterAll(async () => {
    await clearProjectTypePeople(prisma);
    await resetProjectTypeTaxonomy(prisma);
    await ctx.close();
  });

  beforeEach(async () => {
    await ctx.app.get(RedisService).getClient().flushdb();
    await clearProjectTypePeople(prisma);
    base = await resetProjectTypeTaxonomy(prisma);
    token = (await actors.admin()).token;
  });

  const http = () => request(ctx.app.getHttpServer());
  const as = (method: "get" | "post" | "patch" | "put", path: string) =>
    http()[method](`${BASE}${path}`).set("Authorization", `Bearer ${token}`);
  const view = (body: unknown): TaxonomyView =>
    ProjectTypeTaxonomyView.parse(body);
  const groupBySlug = (taxonomy: TaxonomyView, slug: string) => {
    const found = taxonomy.groups.find((g) => g.slug === slug);
    if (!found) throw new Error(`no group ${slug}`);
    return found;
  };
  const typeByKey = (taxonomy: TaxonomyView, key: string) =>
    taxonomy.groups.flatMap((g) => g.types).find((t) => t.key === key);
  const general = () => seedProjectTypeGroup();
  const revision = async () =>
    (
      await prisma.projectTypeTaxonomyMeta.findUniqueOrThrow({
        where: { id: 1 },
      })
    ).revision;
  const createType = (
    groupId: string,
    label: { ar: string; en: string } = LABEL,
    legacyType = "TV",
  ) => as("post", `/groups/${groupId}/types`).send({ label, legacyType });

  describe("auth", () => {
    it("refuses anonymous callers and non-admin tokens; no DELETE route", async () => {
      await http().get(BASE).expect(401);
      const talent = await actors.talent();
      const producer = await actors.producer();
      for (const other of [talent, producer]) {
        await http()
          .get(BASE)
          .set("Authorization", `Bearer ${other.token}`)
          .expect(403);
        await http()
          .post(`${BASE}/groups`)
          .set("Authorization", `Bearer ${other.token}`)
          .send({ name: { ar: "س", en: "X" } })
          .expect(403);
      }
      // No DELETE (decision 3): the route does not exist.
      await http()
        .delete(`${BASE}/types/${seedProjectType("FILM").id}`)
        .set("Authorization", `Bearer ${token}`)
        .expect(404);
    });

    it("lets an admin read the full list, archived nodes included", async () => {
      await prisma.projectTypeEntry.update({
        where: { key: "WEB" },
        data: { archivedAt: new Date() },
      });
      await prisma.projectTypeTaxonomyMeta.update({
        where: { id: 1 },
        data: { revision: { increment: 1 } },
      });

      const res = await as("get", "").expect(200);
      expect(view(res.body).revision).toBe(base + 1);
      expect(typeByKey(view(res.body), "WEB")?.archived).toBe(true);
    });
  });

  describe("groups", () => {
    it("creates a group last with a slug from its English name, bumps the revision and audits", async () => {
      const res = await as("post", "/groups")
        .send({ name: { ar: " تلفزيون ", en: " TV & Streaming " } })
        .expect(201);

      const taxonomy = view(res.body);
      expect(taxonomy.revision).toBe(base + 1);
      const created = taxonomy.groups.at(-1)!;
      expect(created).toMatchObject({
        slug: "tv-streaming",
        name: { ar: "تلفزيون", en: "TV & Streaming" },
        archived: false,
        types: [],
      });
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: "admin.project_type_group_create" },
      });
      expect(audit).toMatchObject({
        subjectType: "project_type_group",
        subjectId: created.id,
      });
      expect(audit.params).toMatchObject({
        before: null,
        after: { slug: "tv-streaming", name: { en: "TV & Streaming" } },
      });
      const pub = await http().get("/v1/taxonomy/project-types").expect(200);
      expect(pub.headers.etag).toBe(`"project-types-r${base + 1}"`);
    });

    it("refuses a duplicate name (409) and bad labels (400)", async () => {
      const dup = await as("post", "/groups")
        .send({ name: { ar: "جديد", en: general().name.en.toUpperCase() } })
        .expect(409);
      expect(dup.body).toMatchObject({
        code: "PROJECT_TYPE_DUPLICATE",
        params: { existingGroupId: general().id },
      });
      for (const name of [
        { ar: "س", en: "  " },
        { ar: "س", en: "x".repeat(61) },
        { en: "Only English" },
      ]) {
        const bad = await as("post", "/groups").send({ name }).expect(400);
        expect(bad.body.code).toBe("VALIDATION_FAILED");
      }
      expect(await revision()).toBe(base);
    });

    it("renames, archives and restores a group; 404 for an unknown one", async () => {
      const renamed = await as("patch", `/groups/${general().id}`)
        .send({ name: { ar: "الأنواع", en: "All types" } })
        .expect(200);
      expect(groupBySlug(view(renamed.body), "general").name.en).toBe(
        "All types",
      );

      const archived = await as("patch", `/groups/${general().id}`)
        .send({ archived: true })
        .expect(200);
      expect(groupBySlug(view(archived.body), "general").archived).toBe(true);
      const restored = await as("patch", `/groups/${general().id}`)
        .send({ archived: false })
        .expect(200);
      expect(groupBySlug(view(restored.body), "general").archived).toBe(false);
      expect(view(restored.body).revision).toBe(base + 3);

      const missing = await as("patch", "/groups/nope")
        .send({ archived: true })
        .expect(404);
      expect(missing.body.code).toBe("NOT_FOUND");
      await as("patch", `/groups/${general().id}`).send({}).expect(400);
    });

    it("reorders groups; a stale or partial list is 409 PROJECT_TYPE_STALE_ORDER", async () => {
      const second = view(
        (
          await as("post", "/groups")
            .send({ name: { ar: "إعلانات", en: "Advertising" } })
            .expect(201)
        ).body,
      ).groups.at(-1)!;

      const res = await as("put", "/groups-order")
        .send({ ids: [second.id, general().id] })
        .expect(200);
      expect(view(res.body).groups.map((g) => g.id)).toEqual([
        second.id,
        general().id,
      ]);

      const stale = await as("put", "/groups-order")
        .send({ ids: [general().id] })
        .expect(409);
      expect(stale.body.code).toBe("PROJECT_TYPE_STALE_ORDER");
      await as("put", "/groups-order").send({ ids: [] }).expect(400);
      await as("put", "/groups-order")
        .send({ ids: [general().id, general().id] })
        .expect(400);
    });
  });

  describe("types", () => {
    it("creates a type last with a permanent UPPER_SNAKE key from its English label", async () => {
      const res = await createType(general().id).expect(201);

      const taxonomy = view(res.body);
      expect(taxonomy.revision).toBe(base + 1);
      const types = groupBySlug(taxonomy, "general").types;
      expect(types.at(-1)).toMatchObject({
        key: "TALK_SHOW",
        label: LABEL,
        archived: false,
        legacyType: "TV",
      });
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: "admin.project_type_create" },
      });
      expect(audit).toMatchObject({
        subjectType: "project_type",
        subjectId: types.at(-1)!.id,
      });

      // Relabelling never changes the key.
      const relabelled = await as("patch", `/types/${types.at(-1)!.id}`)
        .send({ label: { ar: "توك شو", en: "Late-night talk" } })
        .expect(200);
      expect(typeByKey(view(relabelled.body), "TALK_SHOW")?.label.en).toBe(
        "Late-night talk",
      );
    });

    it("refuses a duplicate label with 409 and params.existingTypeId", async () => {
      const film = seedProjectType("FILM");
      const byLabel = await createType(general().id, {
        ar: "جديد",
        en: film.label.en.toLowerCase(),
      }).expect(409);
      expect(byLabel.body).toMatchObject({
        code: "PROJECT_TYPE_DUPLICATE",
        params: { existingTypeId: film.id },
      });

      const talk = view((await createType(general().id).expect(201)).body);
      const renamed = await as("patch", `/types/${typeByKey(talk, "TV")!.id}`)
        .send({ label: { ar: "تلفزيون", en: "talk SHOW" } })
        .expect(409);
      expect(renamed.body.params).toEqual({
        existingTypeId: typeByKey(talk, "TALK_SHOW")!.id,
      });
      expect(await revision()).toBe(base + 1);
    });

    it("suffixes a key a live type with another label already holds", async () => {
      // "Web" → WEB, held by "Web series"; "Film" → FILM, held by "Feature film".
      const web = view(
        (
          await createType(
            general().id,
            { ar: "ويب", en: "Web" },
            "WEB",
          ).expect(201)
        ).body,
      );
      expect(typeByKey(web, "WEB_2")).toMatchObject({
        label: { ar: "ويب", en: "Web" },
        legacyType: "WEB",
      });
      const film = view(
        (await createType(general().id, { ar: "فيلم", en: "Film" }).expect(201))
          .body,
      );
      expect(typeByKey(film, "FILM_2")?.label.en).toBe("Film");
      const again = view(
        (
          await createType(general().id, { ar: "ويب ٢", en: "WEB!" }).expect(
            201,
          )
        ).body,
      );
      expect(typeByKey(again, "WEB_3")?.label.en).toBe("WEB!");
    });

    it("validates the body (400) and answers 404 for an unknown group or type", async () => {
      for (const body of [
        { label: LABEL },
        { label: LABEL, legacyType: "PODCAST" },
        { label: { ar: "", en: "X" }, legacyType: "TV" },
      ]) {
        const res = await as("post", `/groups/${general().id}/types`)
          .send(body)
          .expect(400);
        expect(res.body.code).toBe("VALIDATION_FAILED");
      }
      await createType("nope").expect(404);
      await as("patch", "/types/nope").send({ archived: true }).expect(404);
      await as("patch", `/types/${seedProjectType("TV").id}`)
        .send({ groupId: "nope" })
        .expect(404);
      await as("patch", `/types/${seedProjectType("TV").id}`)
        .send({ key: "RENAMED" })
        .expect(400);
    });

    it("archives and restores a type; a taken label or key is 409", async () => {
      const talk = view((await createType(general().id).expect(201)).body);
      const talkId = typeByKey(talk, "TALK_SHOW")!.id;

      const archived = await as("patch", `/types/${talkId}`)
        .send({ archived: true })
        .expect(200);
      expect(typeByKey(view(archived.body), "TALK_SHOW")?.archived).toBe(true);

      // Its key stays taken: the admin restores it rather than shadowing it.
      const again = await createType(general().id).expect(409);
      expect(again.body.params).toEqual({ existingTypeId: talkId });

      // Its label is free for a live type while it is archived…
      const tvId = seedProjectType("TV").id;
      await as("patch", `/types/${tvId}`)
        .send({ label: { ar: "تلفزيون", en: "Talk show" } })
        .expect(200);
      // …so restoring it now would duplicate a live label.
      const blocked = await as("patch", `/types/${talkId}`)
        .send({ archived: false })
        .expect(409);
      expect(blocked.body).toMatchObject({
        code: "PROJECT_TYPE_DUPLICATE",
        params: { existingTypeId: tvId },
      });

      await as("patch", `/types/${tvId}`)
        .send({ label: seedProjectType("TV").label })
        .expect(200);
      const restored = await as("patch", `/types/${talkId}`)
        .send({ archived: false })
        .expect(200);
      expect(typeByKey(view(restored.body), "TALK_SHOW")?.archived).toBe(false);
    });

    it("moves a type to another group (appended last) and reorders within a group", async () => {
      const ads = view(
        (
          await as("post", "/groups")
            .send({ name: { ar: "إعلانات", en: "Advertising" } })
            .expect(201)
        ).body,
      ).groups.at(-1)!;
      const commercial = seedProjectType("COMMERCIAL");

      const moved = await as("patch", `/types/${commercial.id}`)
        .send({ groupId: ads.id })
        .expect(200);
      const after = view(moved.body);
      expect(groupBySlug(after, ads.slug).types.map((t) => t.key)).toEqual([
        "COMMERCIAL",
      ]);
      expect(
        groupBySlug(after, "general").types.map((t) => t.key),
      ).not.toContain("COMMERCIAL");

      const ids = groupBySlug(after, "general").types.map((t) => t.id);
      const reversed = [...ids].reverse();
      const reordered = await as("put", `/groups/${general().id}/types-order`)
        .send({ ids: reversed })
        .expect(200);
      expect(
        groupBySlug(view(reordered.body), "general").types.map((t) => t.id),
      ).toEqual(reversed);

      const stale = await as("put", `/groups/${general().id}/types-order`)
        .send({ ids: [...reversed, commercial.id] })
        .expect(409);
      expect(stale.body.code).toBe("PROJECT_TYPE_STALE_ORDER");
      await as("put", `/groups/nope/types-order`)
        .send({ ids: reversed })
        .expect(404);
    });

    it("changes a new type's legacy value and retypes its projects in the same write", async () => {
      const producer = await actors.producer();
      const talk = view((await createType(general().id).expect(201)).body);
      const talkId = typeByKey(talk, "TALK_SHOW")!.id;
      const { projectId } = await actors.project(producer.producerId, {
        typeKey: "TALK_SHOW",
      });
      const tv = await actors.project(producer.producerId, { type: "TV" });

      const res = await as("patch", `/types/${talkId}`)
        .send({ legacyType: "SOCIAL" })
        .expect(200);

      expect(typeByKey(view(res.body), "TALK_SHOW")?.legacyType).toBe("SOCIAL");
      const project = await prisma.project.findUniqueOrThrow({
        where: { id: projectId },
      });
      expect(project).toMatchObject({ typeKey: "TALK_SHOW", type: "SOCIAL" });
      // Other projects are untouched.
      expect(
        await prisma.project.findUniqueOrThrow({
          where: { id: tv.projectId },
        }),
      ).toMatchObject({ typeKey: "TV", type: "TV" });
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: "admin.project_type_update", subjectId: talkId },
      });
      expect(audit.params).toMatchObject({
        before: { legacyType: "TV" },
        after: { legacyType: "SOCIAL" },
        projectsRetyped: 1,
      });
    });

    it("makes a producer writing a key wait for an admin legacyType change (no stale type)", async () => {
      const producer = await actors.producer();
      await createType(general().id).expect(201); // TALK_SHOW, legacy TV
      const sleep = (ms: number) =>
        new Promise((resolve) => setTimeout(resolve, ms));
      let projectId = "";

      // The admin's order: the entry first, then its projects' `type`.
      const admin = prisma.$transaction(async (tx) => {
        await tx.projectTypeEntry.update({
          where: { key: "TALK_SHOW" },
          data: { legacyType: "SOCIAL" },
        });
        await sleep(400); // the producer's insert starts meanwhile
        await tx.$executeRaw`
          UPDATE "Project" SET "type" = 'SOCIAL'
          WHERE "typeKey" = 'TALK_SHOW' AND "type" <> 'SOCIAL'`;
      });
      await sleep(100);
      // A producer's insert that commits only after the admin's rewrite ran:
      // without the trigger's FOR SHARE it would keep TV for good.
      const write = prisma.$transaction(
        async (tx) => {
          const row = await tx.project.create({
            data: {
              producerId: producer.producerId,
              title: "Racing the admin",
              type: "TV",
              typeKey: "TALK_SHOW",
              description: "A long enough description to satisfy the schema.",
              city: "Cairo",
              governorate: "Cairo",
            },
          });
          projectId = row.id;
          await sleep(600);
        },
        { timeout: 10_000 },
      );
      await Promise.all([admin, write]);

      expect(
        await prisma.project.findUniqueOrThrow({ where: { id: projectId } }),
      ).toMatchObject({ typeKey: "TALK_SHOW", type: "SOCIAL" });
    });

    it("keeps the legacy value of a type the old → new map points at (400)", async () => {
      const res = await as("patch", `/types/${seedProjectType("FILM").id}`)
        .send({ legacyType: "SHORT_FILM" })
        .expect(400);
      expect(res.body).toMatchObject({
        code: "VALIDATION_FAILED",
        params: { field: "legacyType", legacyType: "FILM" },
      });
      // Sending its own value is a no-op, not an error.
      await as("patch", `/types/${seedProjectType("FILM").id}`)
        .send({ legacyType: "FILM" })
        .expect(200);
    });
  });

  describe("usage", () => {
    it("counts live projects, saved searches by key and credits per type, zeros included", async () => {
      const producer = await actors.producer();
      const talent = await actors.talent();
      const film = await actors.project(producer.producerId, { type: "FILM" });
      await actors.project(producer.producerId, { typeKey: "FILM" });
      const gone = await actors.project(producer.producerId, { type: "FILM" });
      await prisma.project.update({
        where: { id: gone.projectId },
        data: { deletedAt: new Date() },
      });
      await actors.project(producer.producerId, { typeKey: "TV" });
      await actors.credit(film.roleId, producer.producerId, talent.talentId);
      await prisma.savedSearch.createMany({
        data: [
          {
            talentId: talent.talentId,
            name: "a",
            filters: { projectTypeKey: "TV" },
          },
          {
            talentId: talent.talentId,
            name: "b",
            filters: { projectTypeKey: "TV" },
          },
          {
            talentId: talent.talentId,
            name: "c",
            filters: { projectType: "TV" },
          },
          {
            talentId: talent.talentId,
            name: "d",
            filters: { projectTypeGroup: "general" },
          },
        ],
      });

      const res = await as("get", "/usage").expect(200);

      const byTypeId = res.body.byTypeId as Record<string, unknown>;
      expect(Object.keys(byTypeId)).toHaveLength(8);
      expect(byTypeId[seedProjectType("FILM").id]).toEqual({
        projects: 2,
        savedSearches: 0,
        credits: 1,
      });
      expect(byTypeId[seedProjectType("TV").id]).toEqual({
        projects: 1,
        savedSearches: 2,
        credits: 0,
      });
      expect(byTypeId[seedProjectType("EVENT").id]).toEqual({
        projects: 0,
        savedSearches: 0,
        credits: 0,
      });
    });
  });
});
