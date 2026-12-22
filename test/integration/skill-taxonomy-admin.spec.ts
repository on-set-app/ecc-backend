// =============================================================================
// Round 3 — admin CRUD of the skills taxonomy against a real Postgres: every
// route, its 409s, auth, the revision bump and the audit rows.
// =============================================================================
import request from "supertest";

import {
  SkillTaxonomyView,
  type SkillGroupView,
  type SkillTaxonomyView as TaxonomyView,
} from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import {
  clearPeople,
  resetSkillTaxonomy,
  seedSection,
  skillsEtag,
  taxonomyActors,
  type TaxonomyActors,
} from "../helpers/skill-taxonomy";
import { createTestApp, type TestApp } from "../helpers/test-app";

const BASE = "/v1/admin/skill-taxonomy";

describe("integration — skills taxonomy admin", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let actors: TaxonomyActors;
  let token: string;
  let base: number;

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    actors = taxonomyActors(prisma, ctx.app.get(TokenService), "+2010966");
  });

  afterAll(async () => {
    await clearPeople(prisma);
    await resetSkillTaxonomy(prisma);
    await ctx.close();
  });

  beforeEach(async () => {
    await ctx.app.get(RedisService).getClient().flushdb();
    await clearPeople(prisma);
    base = await resetSkillTaxonomy(prisma);
    token = (await actors.admin()).token;
  });

  const http = () => request(ctx.app.getHttpServer());
  const as = (
    method: "get" | "post" | "patch" | "put" | "delete",
    path: string,
  ) => http()[method](`${BASE}${path}`).set("Authorization", `Bearer ${token}`);
  const view = (body: unknown): TaxonomyView => SkillTaxonomyView.parse(body);
  const group = (taxonomy: TaxonomyView, slug: string): SkillGroupView => {
    const found = taxonomy.groups.find((g) => g.slug === slug);
    if (!found) throw new Error(`no group ${slug}`);
    return found;
  };
  const skillByValue = (taxonomy: TaxonomyView, value: string) =>
    taxonomy.groups
      .flatMap((g) => g.sections.flatMap((s) => s.skills))
      .find((k) => k.value === value);
  const revision = async () =>
    (await prisma.skillTaxonomyMeta.findUniqueOrThrow({ where: { id: 1 } }))
      .revision;

  describe("auth", () => {
    it("refuses anonymous callers and non-admin tokens", async () => {
      await http().get(BASE).expect(401);
      const talent = await actors.talent();
      await http()
        .get(BASE)
        .set("Authorization", `Bearer ${talent.token}`)
        .expect(403);
      await http()
        .post(`${BASE}/groups`)
        .set("Authorization", `Bearer ${talent.token}`)
        .send({ name: { ar: "س", en: "X" }, icon: "star" })
        .expect(403);
    });

    it("lets an admin read the full taxonomy, archived nodes included", async () => {
      // The seed archives nothing since round 4 set 3; archive one first.
      const first = view((await as("get", "")).body);
      expect(first.revision).toBe(base);
      const voiceOver = skillByValue(first, "تعليق صوتي")!;
      expect(voiceOver.archived).toBe(false);
      await as("patch", `/skills/${voiceOver.id}`)
        .send({ archived: true })
        .expect(200);
      const res = await as("get", "").expect(200);
      expect(view(res.body).revision).toBe(base + 1);
      expect(skillByValue(view(res.body), "تعليق صوتي")?.archived).toBe(true);
    });
  });

  describe("groups", () => {
    it("creates a group last with a slug from its English name, bumps the revision and audits", async () => {
      const res = await as("post", "/groups")
        .send({
          name: { ar: "فنون يدوية", en: "Arts & Crafts" },
          icon: "paintbrush",
        })
        .expect(201);

      const taxonomy = view(res.body);
      expect(taxonomy.revision).toBe(base + 1);
      const created = taxonomy.groups.at(-1)!;
      expect(created).toMatchObject({
        slug: "arts-crafts",
        icon: "paintbrush",
        audience: "ALL",
        archived: false,
        sections: [],
      });
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: "admin.skill_group_create" },
      });
      expect(audit).toMatchObject({
        subjectType: "skill_group",
        subjectId: created.id,
      });
      expect(audit.params).toMatchObject({
        before: null,
        after: { slug: "arts-crafts", name: { en: "Arts & Crafts" } },
      });
      // The public read moved with it.
      const pub = await http().get("/v1/taxonomy/skills").expect(200);
      expect(pub.headers.etag).toBe(skillsEtag(base + 1));
    });

    it("refuses a duplicate name and a disallowed icon", async () => {
      const existing = group(view((await as("get", "")).body), "sport");
      const dup = await as("post", "/groups")
        .send({
          name: { ar: "جديد", en: existing.name.en.toUpperCase() },
          icon: "star",
        })
        .expect(409);
      expect(dup.body).toMatchObject({
        code: "SKILL_TAXONOMY_DUPLICATE",
        params: { existingGroupId: existing.id },
      });
      await as("post", "/groups")
        .send({ name: { ar: "جديد", en: "New" }, icon: "rocket" })
        .expect(400);
      expect(await revision()).toBe(base);
    });

    it("edits and archives a group without changing its slug", async () => {
      const sport = group(view((await as("get", "")).body), "sport");
      const res = await as("patch", `/groups/${sport.id}`)
        .send({
          name: { ar: "رياضات", en: "Sports" },
          audience: "ADULTS",
          archived: true,
        })
        .expect(200);
      const updated = group(view(res.body), "sport");
      expect(updated).toMatchObject({
        name: { ar: "رياضات", en: "Sports" },
        audience: "ADULTS",
        archived: true,
      });
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: "admin.skill_group_update" },
      });
      expect(audit.params).toMatchObject({
        before: { archived: false },
        after: { archived: true, audience: "ADULTS" },
      });
      await as("patch", `/groups/${sport.id}`).send({}).expect(400);
      await as("patch", "/groups/nope").send({ icon: "star" }).expect(404);
    });

    it("deletes a group only when it holds no skills", async () => {
      const sport = group(view((await as("get", "")).body), "sport");
      const busy = await as("delete", `/groups/${sport.id}`).expect(409);
      expect(busy.body.code).toBe("SKILL_TAXONOMY_NOT_EMPTY");

      const created = view(
        (
          await as("post", "/groups")
            .send({ name: { ar: "فارغة", en: "Empty" }, icon: "star" })
            .expect(201)
        ).body,
      ).groups.at(-1)!;
      await as("post", `/groups/${created.id}/sections`).send({}).expect(201);
      const res = await as("delete", `/groups/${created.id}`).expect(200);
      expect(view(res.body).groups.map((g) => g.id)).not.toContain(created.id);
      expect(
        await prisma.skillSection.count({ where: { groupId: created.id } }),
      ).toBe(0);
    });

    it("reorders groups, refusing a list that is not exactly the current groups", async () => {
      const ids = view((await as("get", "")).body).groups.map((g) => g.id);

      const stale = await as("put", "/groups-order")
        .send({ ids: ids.slice(1) })
        .expect(409);
      expect(stale.body.code).toBe("SKILL_TAXONOMY_STALE_ORDER");
      await as("put", "/groups-order")
        .send({ ids: [...ids.slice(1), "ghost"] })
        .expect(409);

      const reversed = [...ids].reverse();
      const res = await as("put", "/groups-order")
        .send({ ids: reversed })
        .expect(200);
      expect(view(res.body).groups.map((g) => g.id)).toEqual(reversed);
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: "admin.skill_groups_reorder" },
      });
      expect(audit.params).toEqual({ before: ids, after: reversed });
    });
  });

  describe("sections", () => {
    it("creates, retitles, reorders and deletes an empty section", async () => {
      const sport = group(view((await as("get", "")).body), "sport");
      const created = await as("post", `/groups/${sport.id}/sections`)
        .send({ title: { ar: "جديدة", en: "New" }, levels: "PRO" })
        .expect(201);
      const section = group(view(created.body), "sport").sections.at(-1)!;
      expect(section).toMatchObject({
        title: { ar: "جديدة", en: "New" },
        levels: "PRO",
        skills: [],
      });

      const retitled = await as("patch", `/sections/${section.id}`)
        .send({ title: null })
        .expect(200);
      expect(
        group(view(retitled.body), "sport").sections.at(-1)!.title,
      ).toBeNull();

      const ids = group(view(retitled.body), "sport").sections.map((s) => s.id);
      await as("put", `/groups/${sport.id}/sections-order`)
        .send({ ids: ids.slice(1) })
        .expect(409);
      const reordered = await as("put", `/groups/${sport.id}/sections-order`)
        .send({ ids: [...ids].reverse() })
        .expect(200);
      expect(
        group(view(reordered.body), "sport").sections.map((s) => s.id),
      ).toEqual([...ids].reverse());

      await as("delete", `/sections/${section.id}`).expect(200);
      const busy = await as("delete", `/sections/${ids[0]}`).expect(409);
      expect(busy.body.code).toBe("SKILL_TAXONOMY_NOT_EMPTY");
      await as("post", "/groups/nope/sections").send({}).expect(404);
    });
  });

  describe("skills", () => {
    it("creates a skill whose value is its normalized Arabic label", async () => {
      const section = seedSection(null);
      const res = await as("post", `/sections/${section.id}/skills`)
        .send({ label: { ar: "  رماية   بالقوس ", en: "Archery" }, warn: true })
        .expect(201);
      const skill = skillByValue(view(res.body), "رماية بالقوس");
      expect(skill).toMatchObject({
        label: { ar: "رماية بالقوس", en: "Archery" },
        warn: true,
        hideForKids: false,
        archived: false,
      });
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: "admin.skill_create" },
      });
      expect(audit).toMatchObject({
        subjectType: "skill",
        subjectId: skill!.id,
      });
    });

    it("refuses a clash with a stored value (archived too) or an active label", async () => {
      const section = seedSection(null);
      const taxonomy = view((await as("get", "")).body);
      const voiceOver = skillByValue(taxonomy, "تعليق صوتي")!;
      // Archived in place (the seed archives nothing since round 4 set 3).
      await prisma.skill.update({
        where: { id: voiceOver.id },
        data: { archivedAt: new Date() },
      });
      const archivedClash = await as("post", `/sections/${section.id}/skills`)
        .send({ label: { ar: "تعليق صوتي", en: "Narration" } })
        .expect(409);
      expect(archivedClash.body).toMatchObject({
        code: "SKILL_TAXONOMY_DUPLICATE",
        params: { existingSkillId: voiceOver.id },
      });

      const swimming = taxonomy.groups
        .flatMap((g) => g.sections.flatMap((s) => s.skills))
        .find((k) => k.label.en === "Swimming")!;
      const labelClash = await as("post", `/sections/${section.id}/skills`)
        .send({ label: { ar: "عوم", en: "  swimming " } })
        .expect(409);
      expect(labelClash.body.params).toEqual({ existingSkillId: swimming.id });
      expect(await revision()).toBe(base);
    });

    it("edits, archives and restores a skill; renaming onto another skill is refused", async () => {
      const taxonomy = view((await as("get", "")).body);
      const [first, second] = seedSection(null).skills.filter(
        (k) => !k.archived,
      );
      const res = await as("patch", `/skills/${first!.id}`)
        .send({
          label: { ar: "تسمية جديدة", en: "New label" },
          hideForKids: true,
          archived: true,
        })
        .expect(200);
      expect(skillByValue(view(res.body), first!.value)).toMatchObject({
        value: first!.value,
        label: { ar: "تسمية جديدة", en: "New label" },
        hideForKids: true,
        archived: true,
      });
      await as("patch", `/skills/${first!.id}`)
        .send({ archived: false })
        .expect(200);

      const clash = await as("patch", `/skills/${first!.id}`)
        .send({ label: { ar: "أخرى", en: second!.label.en } })
        .expect(409);
      expect(clash.body.params).toEqual({ existingSkillId: second!.id });
      expect(taxonomy.revision).toBe(base);
      expect(await revision()).toBe(base + 2);
    });

    it("hard-deletes only an unused skill and reports usage when refusing", async () => {
      const [held, roleHeld, free] = seedSection(null).skills;
      await actors.talent({ skills: [held!.value] });
      await actors.role({ preferredSkills: [roleHeld!.value] });

      const busy = await as("delete", `/skills/${held!.id}`).expect(409);
      expect(busy.body).toMatchObject({
        code: "SKILL_IN_USE",
        params: { talents: 1, roles: 0, leveledPicks: 0 },
      });
      const roleBusy = await as("delete", `/skills/${roleHeld!.id}`).expect(
        409,
      );
      expect(roleBusy.body.params).toMatchObject({ talents: 0, roles: 1 });

      const res = await as("delete", `/skills/${free!.id}`).expect(200);
      expect(skillByValue(view(res.body), free!.value)).toBeUndefined();
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: "admin.skill_delete" },
      });
      expect(audit.params).toMatchObject({
        before: { value: free!.value },
        after: null,
      });
      await as("delete", `/skills/${free!.id}`).expect(404);
    });

    it("reorders the skills of a section", async () => {
      const section = seedSection(null);
      const ids = section.skills.map((k) => k.id);
      await as("put", `/sections/${section.id}/skills-order`)
        .send({ ids: [...ids, ids[0]] })
        .expect(400);
      await as("put", `/sections/${section.id}/skills-order`)
        .send({ ids: ids.slice(0, -1) })
        .expect(409);
      const res = await as("put", `/sections/${section.id}/skills-order`)
        .send({ ids: [...ids].reverse() })
        .expect(200);
      const after = view(res.body)
        .groups.flatMap((g) => g.sections)
        .find((s) => s.id === section.id)!;
      expect(after.skills.map((k) => k.id)).toEqual([...ids].reverse());
    });
  });
});
