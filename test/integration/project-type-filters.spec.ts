// =============================================================================
// Round 4 set 3 — discovery and saved-search filters on project types against
// a real Postgres (contract §3.5): projectTypeKey, projectTypeGroup (a group
// slug) and the legacy projectType (matches the key's legacyType); at most
// one of the three; unknown keys / slugs match nothing; archived types and
// groups still filter; saved-search alerts honour the new filters.
// =============================================================================
import request from "supertest";

import { DiscoverRolesResult } from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { ProjectModerationService } from "../../src/modules/project/project-moderation.service";
import { SavedSearchAlertService } from "../../src/modules/saved-search/saved-search-alert.service";
import {
  clearProjectTypePeople,
  projectTypeActors,
  resetProjectTypeTaxonomy,
  seedProjectTypeGroup,
  type Actor,
  type ProjectTypeActors,
} from "../helpers/project-types";
import { createTestApp, type TestApp } from "../helpers/test-app";

const SEARCHES = "/v1/talents/me/saved-searches";
const MINUTE = 60_000;
const OLD_GROUP = "old";

describe("integration — project type filters (discovery, saved searches)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let actors: ProjectTypeActors;
  let admin: Actor;
  let talent: Actor & { talentId: string };
  let producer: Actor & { producerId: string };
  let oldGroupId: string;

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    actors = projectTypeActors(prisma, ctx.app.get(TokenService), "+2010969");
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
    talent = await actors.talent();
    producer = await actors.producer();
    // TALK_SHOW (legacy TV) next to the seed; DOCUMENTARY (legacy FILM) in a
    // group that is archived once its project exists.
    await adminCall("post", `/groups/${seedProjectTypeGroup().id}/types`)
      .send({
        label: { ar: "برنامج حواري", en: "Talk show" },
        legacyType: "TV",
      })
      .expect(201);
    const old = await adminCall("post", "/groups")
      .send({ name: { ar: "قديم", en: "Old" } })
      .expect(201);
    oldGroupId = (old.body.groups as { id: string; slug: string }[]).at(-1)!.id;
    await adminCall("post", `/groups/${oldGroupId}/types`)
      .send({ label: { ar: "وثائقي", en: "Documentary" }, legacyType: "FILM" })
      .expect(201);
  });

  const http = () => request(ctx.app.getHttpServer());
  function adminCall(method: "post" | "patch", path: string) {
    return http()
      [method](`/v1/admin/project-types${path}`)
      .set("Authorization", `Bearer ${admin.token}`);
  }
  const archiveOldGroup = () =>
    adminCall("patch", `/groups/${oldGroupId}`)
      .send({ archived: true })
      .expect(200);
  const discover = (query: Record<string, string>) =>
    http()
      .get("/v1/discover/roles")
      .query({ sort: "NEWEST", ...query })
      .set("Authorization", `Bearer ${talent.token}`);
  const roleIds = async (query: Record<string, string>) => {
    const res = await discover(query).expect(200);
    return DiscoverRolesResult.parse(res.body)
      .items.map((item) => item.id)
      .sort();
  };
  const ids = (...roles: { roleId: string }[]) =>
    roles.map((role) => role.roleId).sort();

  describe("discovery", () => {
    let tv: { roleId: string };
    let talk: { roleId: string };
    let doc: { roleId: string };
    let film: { roleId: string };

    beforeEach(async () => {
      tv = await actors.project(producer.producerId, { typeKey: "TV" });
      talk = await actors.project(producer.producerId, {
        typeKey: "TALK_SHOW",
      });
      doc = await actors.project(producer.producerId, {
        typeKey: "DOCUMENTARY",
      });
      film = await actors.project(producer.producerId, { type: "FILM" });
      await archiveOldGroup();
    });

    it("filters by one key, archived ones included", async () => {
      expect(await roleIds({ projectTypeKey: "TALK_SHOW" })).toEqual(ids(talk));
      expect(await roleIds({ projectTypeKey: "DOCUMENTARY" })).toEqual(
        ids(doc),
      );
    });

    it("filters by a group slug, archived groups included", async () => {
      expect(
        await roleIds({ projectTypeGroup: seedProjectTypeGroup().slug }),
      ).toEqual(ids(tv, talk, film));
      expect(await roleIds({ projectTypeGroup: OLD_GROUP })).toEqual(ids(doc));
    });

    it("keeps the legacy projectType matching every key that stands for it", async () => {
      expect(await roleIds({ projectType: "TV" })).toEqual(ids(tv, talk));
      expect(await roleIds({ projectType: "FILM" })).toEqual(ids(doc, film));
      expect(await roleIds({})).toEqual(ids(tv, talk, doc, film));
    });

    it("matches nothing for an unknown key or slug (no error)", async () => {
      expect(await roleIds({ projectTypeKey: "PODCAST" })).toEqual([]);
      expect(await roleIds({ projectTypeGroup: "nope" })).toEqual([]);
    });

    it.each([
      [{ projectType: "TV", projectTypeKey: "TV" }],
      [{ projectTypeKey: "TV", projectTypeGroup: OLD_GROUP }],
      [{ projectType: "TV", projectTypeGroup: OLD_GROUP }],
    ])("refuses more than one type filter: %j", async (query) => {
      const res = await discover(query).expect(400);
      expect(res.body.code).toBe("VALIDATION_FAILED");
    });

    it("carries the key and the legacy type on every row", async () => {
      const res = await discover({ projectTypeKey: "TALK_SHOW" }).expect(200);
      expect(res.body.items[0].project).toMatchObject({
        type: "TV",
        typeKey: "TALK_SHOW",
      });
      const detail = await http()
        .get(`/v1/discover/roles/${talk.roleId}`)
        .set("Authorization", `Bearer ${talent.token}`)
        .expect(200);
      expect(detail.body.project).toMatchObject({
        type: "TV",
        typeKey: "TALK_SHOW",
      });
    });
  });

  describe("saved searches", () => {
    const createSearch = (name: string, filters: object) =>
      http()
        .post(SEARCHES)
        .set("Authorization", `Bearer ${talent.token}`)
        .send({ name, filters, frequency: "INSTANT" });

    it("stores the new filters and refuses two at once or unknown fields", async () => {
      const byKey = await createSearch("Talk", {
        projectTypeKey: "TALK_SHOW",
      }).expect(201);
      expect(byKey.body.filters).toEqual({ projectTypeKey: "TALK_SHOW" });
      const byGroup = await createSearch("Old", {
        projectTypeGroup: OLD_GROUP,
      }).expect(201);
      expect(byGroup.body.filters).toEqual({ projectTypeGroup: OLD_GROUP });

      for (const filters of [
        { projectTypeKey: "TALK_SHOW", projectTypeGroup: OLD_GROUP },
        { projectType: "TV", projectTypeKey: "TALK_SHOW" },
        { projectTypeKey: "TALK_SHOW", projectTypeKeys: ["TV"] },
      ]) {
        const res = await createSearch("Bad", filters).expect(400);
        expect(res.body.code).toBe("VALIDATION_FAILED");
      }
    });

    it("alerts on roles going live by key, by group and by legacy value", async () => {
      const searches = {
        key: (await createSearch("Talk", { projectTypeKey: "TALK_SHOW" })).body
          .id as string,
        group: (await createSearch("Old", { projectTypeGroup: OLD_GROUP })).body
          .id as string,
        legacy: (await createSearch("TV", { projectType: "TV" })).body
          .id as string,
        unknown: (await createSearch("Gone", { projectTypeKey: "PODCAST" }))
          .body.id as string,
      };
      await prisma.savedSearch.updateMany({
        data: { createdAt: new Date(Date.now() - 30 * MINUTE) },
      });

      const pending = await Promise.all(
        ["TV", "TALK_SHOW", "DOCUMENTARY", "COMMERCIAL"].map((typeKey) =>
          actors.project(producer.producerId, {
            typeKey,
            status: "PENDING_REVIEW",
          }),
        ),
      );
      await archiveOldGroup();
      const moderation = ctx.app.get(ProjectModerationService);
      for (const { projectId } of pending) {
        await moderation.approve(projectId, admin.userId);
      }

      const later = new Date(Date.now() + 2 * MINUTE);
      const result = await ctx.app
        .get(SavedSearchAlertService)
        .sweep("INSTANT", later);
      expect(result.notified).toBe(3);

      const counts = await prisma.savedSearch.findMany({
        select: { id: true, newMatchCount: true },
      });
      const countOf = (id: string) =>
        counts.find((row) => row.id === id)?.newMatchCount;
      expect(countOf(searches.key)).toBe(1);
      expect(countOf(searches.group)).toBe(1);
      expect(countOf(searches.legacy)).toBe(2);
      expect(countOf(searches.unknown)).toBe(0);
    });
  });
});
