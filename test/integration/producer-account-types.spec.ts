// =============================================================================
// Round 4 set 3 (W5) — the producer account types against a real Postgres:
// the public read (seed, ETag / 304, convergence after another instance
// writes) and the admin routes (auth, create / relabel / archive / restore /
// reorder, their 4xx, revision bump, audit rows, usage counts).
// =============================================================================
import request from "supertest";

import {
  PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED,
  ProducerAccountTypeTaxonomyView,
  ProducerAccountTypeUsageResponse,
  type ProducerAccountGroup,
  type ProducerAccountTypeTaxonomyView as TaxonomyView,
} from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { resetProducerAccountTypes } from "../helpers/producer-account-types";
import {
  clearPeople,
  taxonomyActors,
  type TaxonomyActors,
} from "../helpers/skill-taxonomy";
import { createTestApp, type TestApp } from "../helpers/test-app";

const PUBLIC = "/v1/taxonomy/producer-account-types";
const ADMIN = "/v1/admin/producer-account-types";

describe("integration — producer account types (round 4 set 3)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let actors: TaxonomyActors;
  let token: string;
  let base: number;

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    actors = taxonomyActors(prisma, ctx.app.get(TokenService), "+2010955");
  });

  afterAll(async () => {
    await clearPeople(prisma);
    await resetProducerAccountTypes(prisma);
    await ctx.close();
  });

  beforeEach(async () => {
    await ctx.app.get(RedisService).getClient().flushdb();
    await clearPeople(prisma);
    base = await resetProducerAccountTypes(prisma);
    token = (await actors.admin()).token;
  });

  const http = () => request(ctx.app.getHttpServer());
  const as = (method: "get" | "post" | "patch" | "put", path: string) =>
    http()[method](`${ADMIN}${path}`).set("Authorization", `Bearer ${token}`);
  const view = (body: unknown): TaxonomyView =>
    ProducerAccountTypeTaxonomyView.parse(body);
  const typesOf = (taxonomy: TaxonomyView, group: ProducerAccountGroup) =>
    taxonomy.groups.find((g) => g.group === group)?.types ?? [];
  const revision = async () =>
    (
      await prisma.producerAccountTypeMeta.findUniqueOrThrow({
        where: { id: 1 },
      })
    ).revision;
  const create = (group: ProducerAccountGroup, en: string, ar: string) =>
    as("post", "/types").send({ group, label: { ar, en } });

  describe("public read", () => {
    it("serves the seed to anyone: four groups in display order", async () => {
      const res = await http().get(PUBLIC).expect(200);

      const taxonomy = view(res.body);
      expect(taxonomy.revision).toBe(base);
      expect(taxonomy.groups).toEqual(
        PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED.groups,
      );
      expect(taxonomy.groups.map((g) => g.group)).toEqual([
        "PRODUCTION_COMPANY",
        "BRAND",
        "AGENCY",
        "INDEPENDENT",
      ]);
      expect(res.headers.etag).toBe(`"producer-account-types-r${base}"`);
      expect(res.headers["cache-control"]).toBe("no-cache");
    });

    it("answers 304 with no body when the client already has the revision", async () => {
      const res = await http()
        .get(PUBLIC)
        .set("If-None-Match", `W/"producer-account-types-r${base}"`)
        .expect(304);

      expect(res.text ?? "").toBe("");
      expect(res.headers.etag).toBe(`"producer-account-types-r${base}"`);
    });

    it("serves the new list as soon as the revision moves (another instance wrote)", async () => {
      await http().get(PUBLIC).expect(200);
      await prisma.$transaction([
        prisma.producerAccountType.update({
          where: { key: "BRAND" },
          data: { labelEn: "Consumer brand" },
        }),
        prisma.producerAccountTypeMeta.update({
          where: { id: 1 },
          data: { revision: { increment: 1 } },
        }),
      ]);

      const res = await http()
        .get(PUBLIC)
        .set("If-None-Match", `"producer-account-types-r${base}"`)
        .expect(200);

      expect(res.headers.etag).toBe(`"producer-account-types-r${base + 1}"`);
      expect(typesOf(view(res.body), "BRAND")[0]?.label.en).toBe(
        "Consumer brand",
      );
    });

    it("keeps archived types in the public list, flagged", async () => {
      const created = view(
        (await create("AGENCY", "PR Agency", "وكالة علاقات عامة").expect(201))
          .body,
      );
      const id = typesOf(created, "AGENCY").at(-1)!.id;
      await as("patch", `/types/${id}`).send({ archived: true }).expect(200);

      const res = await http().get(PUBLIC).expect(200);
      expect(typesOf(view(res.body), "AGENCY").at(-1)).toMatchObject({
        id,
        key: "PR_AGENCY",
        archived: true,
      });
    });
  });

  describe("admin auth", () => {
    it("refuses anonymous callers and non-admin tokens", async () => {
      await http().get(ADMIN).expect(401);
      const talent = await actors.talent();
      await http()
        .get(ADMIN)
        .set("Authorization", `Bearer ${talent.token}`)
        .expect(403);
      await http()
        .post(`${ADMIN}/types`)
        .set("Authorization", `Bearer ${talent.token}`)
        .send({ group: "AGENCY", label: { ar: "س", en: "X" } })
        .expect(403);
    });

    it("lets an admin read the full list", async () => {
      const res = await as("get", "").expect(200);
      expect(view(res.body).revision).toBe(base);
    });

    it("has no delete route and no group CRUD", async () => {
      const id = typesOf(PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED, "BRAND")[0]!.id;
      await http()
        .delete(`${ADMIN}/types/${id}`)
        .set("Authorization", `Bearer ${token}`)
        .expect(404);
      await as("post", "/groups")
        .send({ name: { ar: "س", en: "X" } })
        .expect(404);
    });
  });

  describe("create", () => {
    it("appends a type with a key from its English label, bumps the revision and audits", async () => {
      const res = await create(
        "PRODUCTION_COMPANY",
        "  Post-production House ",
        " شركة مونتاج ",
      ).expect(201);

      const taxonomy = view(res.body);
      expect(taxonomy.revision).toBe(base + 1);
      expect(await revision()).toBe(base + 1);
      const created = typesOf(taxonomy, "PRODUCTION_COMPANY").at(-1)!;
      expect(created).toMatchObject({
        key: "POST_PRODUCTION_HOUSE",
        label: { ar: "شركة مونتاج", en: "Post-production House" },
        archived: false,
      });
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: "admin.producer_account_type_create" },
      });
      expect(audit).toMatchObject({
        subjectType: "producer_account_type",
        subjectId: created.id,
      });
      expect(audit.params).toMatchObject({
        before: null,
        after: {
          key: "POST_PRODUCTION_HOUSE",
          group: "PRODUCTION_COMPANY",
          archived: false,
        },
      });
    });

    it("refuses a label a live type uses with 409 and the clashing type", async () => {
      const brand = typesOf(PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED, "BRAND")[0]!;

      // Same English label, folded: the key would clash too, the label decides.
      const sameEnglish = await create(
        "AGENCY",
        "  brand ",
        "براند جديد",
      ).expect(409);
      expect(sameEnglish.body.code).toBe("PRODUCER_ACCOUNT_TYPE_DUPLICATE");
      expect(sameEnglish.body.params).toEqual({ existingTypeId: brand.id });

      const sameArabic = await create("AGENCY", "Brand house", "براند").expect(
        409,
      );
      expect(sameArabic.body.code).toBe("PRODUCER_ACCOUNT_TYPE_DUPLICATE");
      expect(sameArabic.body.params).toEqual({ existingTypeId: brand.id });
      expect(await revision()).toBe(base);
    });

    it("numbers the key when a live type with a different label holds it", async () => {
      const second = await create("BRAND", "Brand!", "براند تاني").expect(201);
      const third = await create("BRAND", "Brand?", "براند تالت").expect(201);

      expect(typesOf(view(second.body), "BRAND").map((t) => t.key)).toEqual([
        "BRAND",
        "BRAND_2",
      ]);
      expect(typesOf(view(third.body), "BRAND").map((t) => t.key)).toEqual([
        "BRAND",
        "BRAND_2",
        "BRAND_3",
      ]);
      expect(await revision()).toBe(base + 2);
    });

    it("refuses a key an archived type holds with 409 naming it, so the admin restores it", async () => {
      const created = view(
        (await create("AGENCY", "PR Agency", "وكالة علاقات عامة").expect(201))
          .body,
      );
      const archived = typesOf(created, "AGENCY").at(-1)!;
      await as("patch", `/types/${archived.id}`)
        .send({ archived: true })
        .expect(200);
      const before = await revision();

      // A different label that folds to the archived type's key.
      const clash = await create("AGENCY", "PR agency!", "مكتب علاقات").expect(
        409,
      );

      expect(clash.body.code).toBe("PRODUCER_ACCOUNT_TYPE_DUPLICATE");
      expect(clash.body.params).toEqual({ existingTypeId: archived.id });
      expect(await revision()).toBe(before);
    });

    it("refuses a bad body with 400", async () => {
      await as("post", "/types")
        .send({ group: "AGENCY", label: { ar: "وكالة", en: "" } })
        .expect(400);
      await as("post", "/types")
        .send({ group: "STUDIO", label: { ar: "وكالة", en: "Studio" } })
        .expect(400);
      await as("post", "/types")
        .send({ group: "AGENCY", label: { ar: "وكالة", en: "x".repeat(61) } })
        .expect(400);
      expect(await revision()).toBe(base);
    });
  });

  describe("update", () => {
    it("relabels without touching the key, archives and restores", async () => {
      const brand = typesOf(PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED, "BRAND")[0]!;

      const relabelled = view(
        (
          await as("patch", `/types/${brand.id}`)
            .send({ label: { ar: "علامة تجارية", en: "Consumer brand" } })
            .expect(200)
        ).body,
      );
      expect(typesOf(relabelled, "BRAND")[0]).toMatchObject({
        key: "BRAND",
        label: { ar: "علامة تجارية", en: "Consumer brand" },
      });

      const archived = view(
        (
          await as("patch", `/types/${brand.id}`)
            .send({ archived: true })
            .expect(200)
        ).body,
      );
      expect(typesOf(archived, "BRAND")[0]?.archived).toBe(true);
      expect(archived.revision).toBe(base + 2);

      const restored = view(
        (
          await as("patch", `/types/${brand.id}`)
            .send({ archived: false })
            .expect(200)
        ).body,
      );
      expect(typesOf(restored, "BRAND")[0]?.archived).toBe(false);

      const audits = await prisma.auditLog.findMany({
        where: { action: "admin.producer_account_type_update" },
        orderBy: { createdAt: "asc" },
      });
      expect(audits).toHaveLength(3);
      expect(audits[1]?.params).toMatchObject({
        before: { archived: false },
        after: { archived: true },
      });
    });

    it("refuses a relabel onto another live type's label, 404s an unknown id, 400s an empty body", async () => {
      const brand = typesOf(PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED, "BRAND")[0]!;
      const clash = await as("patch", `/types/${brand.id}`)
        .send({ label: { ar: "منتج", en: "Brand" } })
        .expect(409);
      expect(clash.body.code).toBe("PRODUCER_ACCOUNT_TYPE_DUPLICATE");

      await as("patch", "/types/nope").send({ archived: true }).expect(404);
      await as("patch", `/types/${brand.id}`).send({}).expect(400);
      expect(await revision()).toBe(base);
    });

    it("answers a no-op PATCH with the list as it is: no bump, no audit", async () => {
      const brand = typesOf(PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED, "BRAND")[0]!;

      const res = await as("patch", `/types/${brand.id}`)
        .send({ label: { ...brand.label }, archived: false })
        .expect(200);

      expect(view(res.body).revision).toBe(base);
      expect(await revision()).toBe(base);
      expect(
        await prisma.auditLog.count({
          where: { action: "admin.producer_account_type_update" },
        }),
      ).toBe(0);
    });
  });

  describe("reorder", () => {
    it("reorders one group and audits the old and new order", async () => {
      const first = typesOf(
        view(
          (await create("AGENCY", "Casting Agency", "وكالة كاستنج").expect(201))
            .body,
        ),
        "AGENCY",
      );
      const ids = first.map((type) => type.id);
      const reversed = [...ids].reverse();

      const res = await as("put", "/groups/AGENCY/types-order")
        .send({ ids: reversed })
        .expect(200);

      expect(typesOf(view(res.body), "AGENCY").map((t) => t.id)).toEqual(
        reversed,
      );
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: "admin.producer_account_types_reorder" },
      });
      expect(audit).toMatchObject({
        subjectType: "producer_account_group",
        subjectId: "AGENCY",
      });
      expect(audit.params).toEqual({ before: ids, after: reversed });
    });

    it("refuses a stale list with 409 and an unknown group with 404", async () => {
      const brand = typesOf(PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED, "BRAND")[0]!;
      const stale = await as("put", "/groups/AGENCY/types-order")
        .send({ ids: [brand.id] })
        .expect(409);
      expect(stale.body.code).toBe("PRODUCER_ACCOUNT_TYPE_STALE_ORDER");

      await as("put", "/groups/STUDIO/types-order")
        .send({ ids: [brand.id] })
        .expect(404);
      expect(await revision()).toBe(base);
    });

    it("answers a reorder to the same order with the list as it is: no bump, no audit", async () => {
      const brand = typesOf(PRODUCER_ACCOUNT_TYPE_TAXONOMY_SEED, "BRAND")[0]!;

      const res = await as("put", "/groups/BRAND/types-order")
        .send({ ids: [brand.id] })
        .expect(200);

      expect(view(res.body).revision).toBe(base);
      expect(await revision()).toBe(base);
      expect(
        await prisma.auditLog.count({
          where: { action: "admin.producer_account_types_reorder" },
        }),
      ).toBe(0);
    });
  });

  describe("usage", () => {
    let phoneSeq = 0;
    async function producer(data: {
      companyType: string;
      accountGroup: ProducerAccountGroup | null;
      accountTypeKey: string | null;
      deleted?: boolean;
    }): Promise<void> {
      phoneSeq += 1;
      const user = await prisma.user.create({
        data: {
          phone: `+2010955880${String(phoneSeq).padStart(2, "0")}`,
          role: "PRODUCER",
        },
      });
      await prisma.producerProfile.create({
        data: {
          userId: user.id,
          companyName: `Usage ${phoneSeq}`,
          companyType: data.companyType,
          city: "Cairo",
          governorate: "Cairo",
          accountGroup: data.accountGroup,
          accountTypeKey: data.accountTypeKey,
          deletedAt: data.deleted ? new Date() : null,
        },
      });
    }

    it("counts the live producers on each type", async () => {
      await producer({
        companyType: "agency",
        accountGroup: "AGENCY",
        accountTypeKey: "ADVERTISING_AGENCY",
      });
      await producer({
        companyType: "agency",
        accountGroup: "AGENCY",
        accountTypeKey: "ADVERTISING_AGENCY",
        deleted: true,
      });
      await producer({
        companyType: "brand",
        accountGroup: "BRAND",
        accountTypeKey: "BRAND",
      });

      const res = await as("get", "/usage").expect(200);

      const usage = ProducerAccountTypeUsageResponse.parse(res.body);
      expect(usage.byTypeId).toEqual({
        pat_advertising_agency: { producers: 1 },
        pat_brand: { producers: 1 },
      });
    });

    it("counts a row an older revision wrote under the type the API reads for it", async () => {
      // Created without a group or type: the group's default.
      await producer({
        companyType: "studio",
        accountGroup: null,
        accountTypeKey: null,
      });
      // companyType moved, the stored group and type stayed behind: the new
      // group's default, not the stale key.
      await producer({
        companyType: "brand",
        accountGroup: "AGENCY",
        accountTypeKey: "ADVERTISING_AGENCY",
      });

      const res = await as("get", "/usage").expect(200);

      expect(ProducerAccountTypeUsageResponse.parse(res.body).byTypeId).toEqual(
        {
          pat_media_production_house: { producers: 1 },
          pat_brand: { producers: 1 },
        },
      );
    });
  });
});
