// =============================================================================
// Round 4 set 3 — GET /v1/taxonomy/project-types against a real Postgres: the
// seeded list, ETag / 304, and convergence after another instance bumps the
// revision (contract §3.1).
// =============================================================================
import request from "supertest";

import {
  PROJECT_TYPE_TAXONOMY_SEED,
  ProjectTypeTaxonomyView,
  projectTypeTaxonomyEtag,
} from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { resetProjectTypeTaxonomy } from "../helpers/project-types";
import { createTestApp, type TestApp } from "../helpers/test-app";

const ROUTE = "/v1/taxonomy/project-types";

describe("integration — project types public read", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let base: number;

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
  });

  afterAll(async () => {
    await resetProjectTypeTaxonomy(prisma);
    await ctx.close();
  });

  beforeEach(async () => {
    await ctx.app.get(RedisService).getClient().flushdb();
    base = await resetProjectTypeTaxonomy(prisma);
  });

  const http = () => request(ctx.app.getHttpServer());

  it("serves the seeded list to anyone, with its revision ETag", async () => {
    const res = await http().get(ROUTE).expect(200);

    const view = ProjectTypeTaxonomyView.parse(res.body);
    expect(view.revision).toBe(base);
    expect(view.groups).toEqual(PROJECT_TYPE_TAXONOMY_SEED.groups);
    expect(res.headers.etag).toBe(`"project-types-r${base}"`);
    expect(res.headers.etag).toBe(projectTypeTaxonomyEtag(base));
    expect(res.headers["cache-control"]).toBe("no-cache");
  });

  it("answers 304 with no body when the client already has the revision", async () => {
    const strong = await http()
      .get(ROUTE)
      .set("If-None-Match", `"project-types-r${base}"`)
      .expect(304);
    expect(strong.text ?? "").toBe("");
    expect(strong.headers.etag).toBe(`"project-types-r${base}"`);

    await http()
      .get(ROUTE)
      .set("If-None-Match", `W/"project-types-r${base}"`)
      .expect(304);
    await http()
      .get(ROUTE)
      .set("If-None-Match", `"project-types-r${base - 1}"`)
      .expect(200);
  });

  it("includes archived types and groups, flagged", async () => {
    await prisma.$transaction([
      prisma.projectTypeEntry.update({
        where: { key: "EVENT" },
        data: { archivedAt: new Date() },
      }),
      prisma.projectTypeTaxonomyMeta.update({
        where: { id: 1 },
        data: { revision: { increment: 1 } },
      }),
    ]);

    const res = await http().get(ROUTE).expect(200);

    const types = ProjectTypeTaxonomyView.parse(res.body).groups.flatMap(
      (group) => group.types,
    );
    expect(types.find((type) => type.key === "EVENT")).toMatchObject({
      archived: true,
      legacyType: "EVENT",
    });
    expect(types).toHaveLength(8);
  });

  it("serves the new list as soon as the revision moves (another instance wrote)", async () => {
    await http().get(ROUTE).expect(200);
    await prisma.$transaction([
      prisma.projectTypeEntry.update({
        where: { key: "TV" },
        data: { labelEn: "Television" },
      }),
      prisma.projectTypeTaxonomyMeta.update({
        where: { id: 1 },
        data: { revision: { increment: 1 } },
      }),
    ]);

    const res = await http()
      .get(ROUTE)
      .set("If-None-Match", `"project-types-r${base}"`)
      .expect(200);

    expect(res.headers.etag).toBe(`"project-types-r${base + 1}"`);
    const labels = ProjectTypeTaxonomyView.parse(res.body).groups.flatMap(
      (group) => group.types.map((type) => type.label.en),
    );
    expect(labels).toContain("Television");
  });
});
