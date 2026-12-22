// =============================================================================
// Round 3 — GET /v1/taxonomy/skills against a real Postgres: the seeded tree,
// ETag / 304, and convergence after another instance bumps the revision.
// =============================================================================
import request from "supertest";

import {
  SKILL_LEVEL_SCALES,
  SKILL_TAXONOMY_SEED,
  SkillTaxonomyView,
  type SkillGroupView,
} from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { resetSkillTaxonomy, skillsEtag } from "../helpers/skill-taxonomy";
import { createTestApp, type TestApp } from "../helpers/test-app";

const ARCHIVED_SKILL = "دبلجة";

/** The seed's groups with one skill archived. */
function withArchived(value: string): SkillGroupView[] {
  return SKILL_TAXONOMY_SEED.groups.map((group) => ({
    ...group,
    sections: group.sections.map((section) => ({
      ...section,
      skills: section.skills.map((skill) =>
        skill.value === value ? { ...skill, archived: true } : skill,
      ),
    })),
  }));
}

describe("integration — skills taxonomy public read", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let base: number;

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
  });

  afterAll(async () => {
    await resetSkillTaxonomy(prisma);
    await ctx.close();
  });

  beforeEach(async () => {
    await ctx.app.get(RedisService).getClient().flushdb();
    base = await resetSkillTaxonomy(prisma);
  });

  const http = () => request(ctx.app.getHttpServer());

  it("serves the seeded taxonomy to anyone, archived skills flagged", async () => {
    // The seed archives nothing since round 4 set 3; archive one first, the
    // way an admin write does (row + revision in one transaction).
    await prisma.$transaction([
      prisma.skill.update({
        where: { value: ARCHIVED_SKILL },
        data: { archivedAt: new Date() },
      }),
      prisma.skillTaxonomyMeta.update({
        where: { id: 1 },
        data: { revision: { increment: 1 } },
      }),
    ]);

    const res = await http().get("/v1/taxonomy/skills").expect(200);

    const view = SkillTaxonomyView.parse(res.body);
    expect(view.revision).toBe(base + 1);
    expect(view.groups).toEqual(withArchived(ARCHIVED_SKILL));
    expect(
      view.groups
        .flatMap((g) => g.sections.flatMap((s) => s.skills))
        .filter((skill) => skill.archived)
        .map((skill) => skill.value),
    ).toEqual([ARCHIVED_SKILL]);
    expect(res.headers.etag).toBe(skillsEtag(base + 1));
    expect(res.headers["cache-control"]).toBe("no-cache");
  });

  it("lists every level scale with its labels (round 4 set 3, UX phase B3a)", async () => {
    const res = await http().get("/v1/taxonomy/skills").expect(200);

    const view = SkillTaxonomyView.parse(res.body);
    expect(view.levelScales).toEqual(SKILL_LEVEL_SCALES);
    expect(view.levelScales.map((scale) => scale.key)).toEqual([
      "LANG",
      "PRO",
      "BACKGROUND",
      "LICENCE",
      "STUNT",
      "ACCENT",
    ]);
    expect(view.levelScales[0]!.levels[0]).toEqual({
      value: "مبتدئ",
      label: { ar: "مبتدئ", en: "Basic" },
    });
    // UX phase B3a: a level that left its ladder stays in `levels` (shipped
    // builds lower any level missing there) and is also listed apart, with
    // the rung it ranks as, so a new picker can leave it out.
    expect(view.levelScales[1]!.levels.map((level) => level.value)).toEqual([
      "خبرة بسيطة",
      "هوبي",
      "خبرة متوسطة",
      "متقدم",
      "احترافي",
    ]);
    expect(view.levelScales[1]!.legacyLevels).toEqual([
      {
        value: "هوبي",
        label: { ar: "هوبي", en: "Hobby" },
        rankAs: "خبرة بسيطة",
      },
      {
        value: "احترافي",
        label: { ar: "احترافي", en: "Professional" },
        rankAs: "متقدم",
      },
    ]);
  });

  it("answers 304 with no body when the client already has the revision", async () => {
    const res = await http()
      .get("/v1/taxonomy/skills")
      .set("If-None-Match", `W/${skillsEtag(base)}`)
      .expect(304);

    expect(res.text ?? "").toBe("");
    expect(res.headers.etag).toBe(skillsEtag(base));
  });

  // UX phase B3a: the level scales changed in code, so a copy validated by
  // the revision alone (an older API's ETag) must miss.
  it("answers 200 to the revision-only ETag an older API served", async () => {
    const res = await http()
      .get("/v1/taxonomy/skills")
      .set("If-None-Match", `"skills-r${base}"`)
      .expect(200);
    expect(res.headers.etag).toBe(skillsEtag(base));
  });

  it("serves the new tree as soon as the revision moves (another instance wrote)", async () => {
    await http().get("/v1/taxonomy/skills").expect(200);
    await prisma.$transaction([
      prisma.skill.update({
        where: { value: "رسم" },
        data: { labelEn: "Painting & drawing" },
      }),
      prisma.skillTaxonomyMeta.update({
        where: { id: 1 },
        data: { revision: { increment: 1 } },
      }),
    ]);

    const res = await http()
      .get("/v1/taxonomy/skills")
      .set("If-None-Match", skillsEtag(base))
      .expect(200);

    expect(res.headers.etag).toBe(skillsEtag(base + 1));
    const labels = SkillTaxonomyView.parse(res.body).groups.flatMap((g) =>
      g.sections.flatMap((s) => s.skills.map((k) => k.label.en)),
    );
    expect(labels).toContain("Painting & drawing");
  });
});
