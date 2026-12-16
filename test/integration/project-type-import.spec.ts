// =============================================================================
// Round 4 set 3 — a project type content import (docs/round-4/
// PROJECT-TYPE-IMPORT.md), run twice against a real Postgres. The fixture
// replaces the provisional list: new groups, finer keys for the old values
// (FILM → FEATURE_FILM, TV → TV_SERIES, …), an admin-made key the file keeps
// (TALK_SHOW) and one whose legacyType it changes (PODCAST), and an admin
// group it leaves out. Checks the tree, projects, approved snapshots, saved
// searches, the map the trigger uses, the revision, and that a second run
// changes nothing.
// =============================================================================
import { readFileSync } from "node:fs";
import { join } from "node:path";

import request from "supertest";

import { ProjectTypeValues } from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { buildProjectTypeImportSql } from "../../src/modules/project-type-taxonomy/import/project-type-import-sql";
import { parseProjectTypeImport } from "../../src/modules/project-type-taxonomy/import/project-type-import.schema";
import {
  buildLegacyProjectTypeKeySql,
  PROJECT_TYPE_TAXONOMY_META_ID,
} from "../../src/modules/project-type-taxonomy/seed/project-type-migration-sql";
import { PROVISIONAL_LEGACY_PROJECT_TYPE_MAP } from "../../src/modules/project-type-taxonomy/seed/provisional-project-types";
import {
  clearProjectTypePeople,
  projectTypeActors,
  resetProjectTypeTaxonomy,
  seedProjectTypeGroup,
  splitSqlStatements,
  type Actor,
} from "../helpers/project-types";
import { createTestApp, type TestApp } from "../helpers/test-app";

const MIGRATION = "20261220130000_fixture_project_types";
const CONTENT = parseProjectTypeImport(
  JSON.parse(
    readFileSync(
      join(__dirname, "../fixtures/project-type-import.fixture.json"),
      "utf8",
    ),
  ),
);
const IMPORT_SQL = buildProjectTypeImportSql(CONTENT, MIGRATION);

const PROJECT_BODY = {
  title: "Imported types",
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

const EDITED_TITLE = "Imported types, edited";

describe("integration — project type content import", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let admin: Actor;
  let producer: Actor & { producerId: string };
  /** Project ids by what the arrange step made them. */
  const ids: Record<string, string> = {};
  const searchIds: Record<string, string> = {};
  let revisionBefore: number;
  let typeIdsBefore: string[];
  let afterFirst: Awaited<ReturnType<typeof dump>>;
  let afterSecond: Awaited<ReturnType<typeof dump>>;

  const http = () => request(ctx.app.getHttpServer());
  const asAdmin = (method: "get" | "post", path: string) =>
    http()[method](path).set("Authorization", `Bearer ${admin.token}`);
  const asProducer = (method: "post" | "patch", path: string) =>
    http()[method](path).set("Authorization", `Bearer ${producer.token}`);

  async function runSql(sql: string): Promise<void> {
    for (const statement of splitSqlStatements(sql)) {
      await prisma.$executeRawUnsafe(statement);
    }
  }
  /** Back to the provisional map the other suites rely on. */
  const restoreProvisionalMap = () =>
    runSql(buildLegacyProjectTypeKeySql(PROVISIONAL_LEGACY_PROJECT_TYPE_MAP));

  async function adminType(
    groupId: string,
    en: string,
    ar: string,
    legacy: string,
  ) {
    await asAdmin("post", `/v1/admin/project-types/groups/${groupId}/types`)
      .send({ label: { ar, en }, legacyType: legacy })
      .expect(201);
  }

  async function liveProject(typeKey: string): Promise<string> {
    const project = await asProducer("post", "/v1/projects")
      .send({ ...PROJECT_BODY, typeKey })
      .expect(201);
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

  async function revision(): Promise<number> {
    return (
      await prisma.projectTypeTaxonomyMeta.findUniqueOrThrow({
        where: { id: PROJECT_TYPE_TAXONOMY_META_ID },
      })
    ).revision;
  }

  /** Every row the import may write, as stored. */
  async function dump() {
    return {
      revision: await revision(),
      groups: await prisma.projectTypeGroup.findMany({
        orderBy: { id: "asc" },
      }),
      types: await prisma.projectTypeEntry.findMany({ orderBy: { id: "asc" } }),
      projects: await prisma.project.findMany({
        orderBy: { id: "asc" },
        select: {
          id: true,
          type: true,
          typeKey: true,
          approvedSnapshot: true,
          updatedAt: true,
        },
      }),
      searches: await prisma.savedSearch.findMany({
        orderBy: { id: "asc" },
        select: { id: true, filters: true, updatedAt: true },
      }),
    };
  }

  /** The tree in display order: slug, archived, and "KEY:legacy" per type. */
  async function tree() {
    const groups = await prisma.projectTypeGroup.findMany({
      orderBy: { position: "asc" },
      include: { types: { orderBy: { position: "asc" } } },
    });
    return groups.map((group) => ({
      slug: group.slug,
      name: group.nameEn,
      archived: group.archivedAt !== null,
      types: group.types.map(
        (type) =>
          `${type.key}:${type.legacyType}${type.archivedAt ? " (archived)" : ""}`,
      ),
    }));
  }

  const stored = (id: string) =>
    prisma.project.findUniqueOrThrow({
      where: { id },
      select: { type: true, typeKey: true, approvedSnapshot: true },
    });
  const snapshotFields = async (id: string) =>
    ((await stored(id)).approvedSnapshot as { fields: Record<string, unknown> })
      .fields;

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    const actors = projectTypeActors(
      prisma,
      ctx.app.get(TokenService),
      "+2010969",
    );
    await ctx.app.get(RedisService).getClient().flushdb();
    await clearProjectTypePeople(prisma);
    await restoreProvisionalMap();
    await resetProjectTypeTaxonomy(prisma);
    admin = await actors.admin();
    producer = await actors.producer();
    const talent = await actors.talent();

    // Admin edits since the provisional list: two finer keys, and a group
    // the content file does not know.
    const general = seedProjectTypeGroup().id;
    await adminType(general, "Talk show", "برنامج حواري", "TV");
    await adminType(general, "Podcast", "بودكاست", "COMMERCIAL");
    const old = await asAdmin("post", "/v1/admin/project-types/groups")
      .send({ name: { ar: "قديم", en: "Old" } })
      .expect(201);
    const oldGroupId = (old.body.groups as { id: string }[]).at(-1)!.id;
    await adminType(oldGroupId, "Showreel", "شوريل", "FILM");

    ids.film = await liveProject("FILM");
    ids.tvBeforeKeys = await liveProject("TV");
    // An approval from before keys existed records only `type`.
    await prisma.$executeRaw`
      UPDATE "Project"
      SET "approvedSnapshot" = "approvedSnapshot" #- '{fields,typeKey}'
      WHERE "id" = ${ids.tvBeforeKeys}`;
    ids.talkShow = await liveProject("TALK_SHOW");
    ids.podcast = await liveProject("PODCAST");
    const project = async (data: { type?: "SOCIAL"; typeKey?: string }) =>
      (await actors.project(producer.producerId, data)).projectId;
    ids.socialDeleted = await project({ type: "SOCIAL" });
    await prisma.project.update({
      where: { id: ids.socialDeleted },
      data: { deletedAt: new Date() },
    });
    ids.event = await project({ typeKey: "EVENT" });
    ids.commercial = await project({ typeKey: "COMMERCIAL" });
    ids.showreel = await project({ typeKey: "SHOWREEL" });

    const search = (name: string, filters: object) =>
      prisma.savedSearch
        .create({ data: { talentId: talent.talentId, name, filters } })
        .then((row) => (searchIds[name] = row.id));
    await search("film", { projectTypeKey: "FILM" });
    await search("tvInGroup", {
      projectTypeKey: "TV",
      projectTypeGroup: "general",
    });
    await search("talkShow", { projectTypeKey: "TALK_SHOW" });
    await search("legacy", { projectType: "FILM" });

    revisionBefore = await revision();
    typeIdsBefore = (await prisma.projectTypeEntry.findMany()).map((t) => t.id);

    await runSql(IMPORT_SQL);
    afterFirst = await dump();
    await runSql(IMPORT_SQL);
    afterSecond = await dump();
  });

  afterAll(async () => {
    await clearProjectTypePeople(prisma);
    await restoreProvisionalMap();
    await resetProjectTypeTaxonomy(prisma);
    await ctx.close();
  });

  it("upserts groups by slug and types by key, in the file's order", async () => {
    expect(await tree()).toEqual([
      {
        slug: "film",
        name: "Film",
        archived: false,
        types: [
          "FEATURE_FILM:FILM",
          "SHORT_FILM:SHORT_FILM",
          "DOCUMENTARY:FILM",
        ],
      },
      {
        slug: "tv",
        name: "Television",
        archived: false,
        types: ["TV_SERIES:TV", "TALK_SHOW:TV", "WEB:WEB"],
      },
      {
        slug: "general",
        name: "Other",
        archived: false,
        types: [
          "COMMERCIAL:COMMERCIAL",
          "SOCIAL_MEDIA:SOCIAL",
          "LIVE_EVENT:EVENT",
          "MUSIC_VIDEO:MUSIC_VIDEO",
          "PODCAST:SOCIAL",
          "RADIO_AD:COMMERCIAL (archived)",
          // Left out: archived where they were, after the file's types.
          "FILM:FILM (archived)",
          "TV:TV (archived)",
          "SOCIAL:SOCIAL (archived)",
          "EVENT:EVENT (archived)",
        ],
      },
      {
        slug: "old",
        name: "Old",
        archived: true,
        types: ["SHOWREEL:FILM (archived)"],
      },
    ]);
    const radio = await prisma.projectTypeEntry.findUniqueOrThrow({
      where: { key: "RADIO_AD" },
    });
    expect(radio).toMatchObject({
      id: "pt_radio_ad",
      labelEn: "Radio ad's spot",
    });
  });

  it("keeps the ids of existing nodes and deletes nothing", async () => {
    const after = new Set(afterFirst.types.map((type) => type.id));
    expect(typeIdsBefore.filter((id) => !after.has(id))).toEqual([]);
    const byKey = (key: string) =>
      afterFirst.types.find((type) => type.key === key)?.id;
    expect(byKey("SHORT_FILM")).toBe("pt_short_film");
    expect(byKey("FEATURE_FILM")).toBe("pt_feature_film");
    expect(byKey("TALK_SHOW")).toMatch(/^c[a-z0-9]{20,}$/); // the admin's cuid
  });

  it("moves projects of a remapped old value to the new key; type stays", async () => {
    const pairs = Object.fromEntries(
      await Promise.all(
        Object.entries(ids).map(async ([name, id]) => {
          const { type, typeKey } = await stored(id);
          return [name, `${typeKey}:${type}`] as const;
        }),
      ),
    );
    expect(pairs).toEqual({
      film: "FEATURE_FILM:FILM",
      tvBeforeKeys: "TV_SERIES:TV",
      talkShow: "TALK_SHOW:TV", // a finer key is the producer's choice
      podcast: "PODCAST:SOCIAL", // the file changed PODCAST's legacyType
      socialDeleted: "SOCIAL_MEDIA:SOCIAL",
      event: "LIVE_EVENT:EVENT",
      commercial: "COMMERCIAL:COMMERCIAL",
      showreel: "SHOWREEL:FILM", // archived key: kept
    });
  });

  it("rewrites approved snapshots to the key the project now has", async () => {
    expect(await snapshotFields(ids.film!)).toMatchObject({
      type: "FILM",
      typeKey: "FEATURE_FILM",
    });
    expect(await snapshotFields(ids.tvBeforeKeys!)).toMatchObject({
      type: "TV",
      typeKey: "TV_SERIES",
    });
    expect(await snapshotFields(ids.talkShow!)).toMatchObject({
      typeKey: "TALK_SHOW",
    });
    expect(await snapshotFields(ids.podcast!)).toMatchObject({
      type: "COMMERCIAL",
      typeKey: "PODCAST",
    });
  });

  it("shows a re-review only the producer's own edit", async () => {
    for (const name of ["film", "tvBeforeKeys", "talkShow", "podcast"]) {
      const id = ids[name]!;
      await asProducer("patch", `/v1/projects/${id}`)
        .send({ title: EDITED_TITLE })
        .expect(200);
      const review = await asAdmin("get", `/v1/admin/projects/${id}`).expect(
        200,
      );
      expect({ name, changes: review.body.review.changes }).toEqual({
        name,
        changes: [
          { field: "title", before: PROJECT_BODY.title, after: EDITED_TITLE },
        ],
      });
    }
  });

  it("rewrites saved searches naming a remapped key", () => {
    const filters = (name: string) =>
      afterFirst.searches.find((row) => row.id === searchIds[name])?.filters;
    expect(filters("film")).toEqual({ projectTypeKey: "FEATURE_FILM" });
    expect(filters("tvInGroup")).toEqual({
      projectTypeKey: "TV_SERIES",
      projectTypeGroup: "general",
    });
    expect(filters("talkShow")).toEqual({ projectTypeKey: "TALK_SHOW" });
    expect(filters("legacy")).toEqual({ projectType: "FILM" });
  });

  it("replaces the map the trigger and set-2 writes use", async () => {
    for (const legacy of ProjectTypeValues) {
      const [row] = await prisma.$queryRawUnsafe<{ key: string }[]>(
        `SELECT "project_type_legacy_key"($1::"ProjectType") AS "key"`,
        legacy,
      );
      expect({ legacy, key: row?.key }).toEqual({
        legacy,
        key: CONTENT.legacyMap[legacy],
      });
    }
    const typeOnly = await projectTypeActors(
      prisma,
      ctx.app.get(TokenService),
      "+2010970",
    ).project(producer.producerId, { type: "FILM" });
    expect(await stored(typeOnly.projectId)).toMatchObject({
      type: "FILM",
      typeKey: "FEATURE_FILM",
    });
    await prisma.$executeRaw`
      UPDATE "Project" SET "type" = 'TV' WHERE "id" = ${typeOnly.projectId}`;
    expect(await stored(typeOnly.projectId)).toMatchObject({
      type: "TV",
      typeKey: "TV_SERIES",
    });
  });

  it("bumps the revision once", () => {
    expect(afterFirst.revision).toBe(revisionBefore + 1);
  });

  it("changes nothing on a second run", () => {
    expect(afterSecond).toEqual(afterFirst);
  });
});
