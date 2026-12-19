import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import request from "supertest";
import { z } from "zod";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { prismaTapeKeySource } from "../../src/ops/purge-tape-objects";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// Simplification — self-tape is gone (docs/round-4/SIMPLIFICATION.md).
// -----------------------------------------------------------------------------
// Pinned here:
//
//   1. The tape routes no longer exist: a plain router 404 (HTTP_404), not a
//      NOT_FOUND from a controller that is still mounted. A TAPE upload
//      presign is refused at the DTO (400), so no new tape reaches R2.
//   2. The response fields builds already on phones still read are constants
//      for one release: Application.hasTape false, RoleStats.withTape 0,
//      HubCounters.tapesRequested 0 (ClientLinkView.includeTapes false, and
//      includeTapes accepted and ignored on create, are pinned in
//      client-links.spec). They still parse with those builds' own schemas,
//      frozen below as they were at 57dfe2f.
//   3. 20261218120000_remove_self_tape dropped the TapeRequest table, its
//      status enum, Application.hasTape, ClientLink.includeTapes and the four
//      TAPE_* notification types, and nothing in this build reads them.
//   4. The deploy-time purge job's queries run against Postgres: the table
//      keys while a TapeRequest table exists, "gone" after the drop, and the
//      media-asset guard.
// =============================================================================

const PHONES = {
  producer: "+201077910001",
  talent: "+201077910002",
};

const REPO_ROOT = join(__dirname, "..", "..");

/** Every route the tape controller mounted (57dfe2f, src/modules/tape). */
const REMOVED_ROUTES: Array<["get" | "post", string]> = [
  ["post", "/v1/applications/:id/tape-requests"],
  ["get", "/v1/applications/:id/tape-requests"],
  ["get", "/v1/tape-requests/me"],
  ["post", "/v1/tape-requests/:id/submit"],
  ["post", "/v1/tape-requests/:id/decline"],
  ["post", "/v1/tape-requests/:id/cancel"],
  ["post", "/v1/tape-requests/:id/watched"],
];

// -----------------------------------------------------------------------------
// FROZEN — the fields as builds already on phones declare them, copied from
// 57dfe2f: src/shared/dto/application.ts (ApplicationView.hasTape),
// src/shared/dto/project.ts (RoleStats.withTape) and src/shared/dto/hub.ts
// (HubCounters.tapesRequested). Never edit them to match the server. Delete
// them with the fields next release.
// -----------------------------------------------------------------------------
const OldApplicationHasTape = z.object({ hasTape: z.boolean() });
const OldRoleStatsWithTape = z.object({ withTape: z.number().int() });
const OldHubCounters = z.object({
  pendingApplications: z.number().int().nonnegative(),
  savedDrafts: z.number().int().nonnegative(),
  tapesRequested: z.number().int().nonnegative(),
  completedThisMonth: z.number().int().nonnegative(),
});

/** Every .ts file under `dir`, recursively. */
function tsFilesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return tsFilesUnder(path);
    return name.endsWith(".ts") ? [path] : [];
  });
}

interface World {
  talentId: string;
  talentToken: string;
  producerToken: string;
  projectId: string;
  applicationId: string;
}

describe("integration — self-tape removed (simplification)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let redis: RedisService;
  let tokens: TokenService;

  const server = () => ctx.app.getHttpServer();

  async function cleanup(): Promise<void> {
    await prisma.mediaAsset.deleteMany();
    await prisma.message.deleteMany();
    await prisma.thread.deleteMany();
    await prisma.booking.deleteMany();
    await prisma.application.deleteMany();
    await prisma.role.deleteMany();
    await prisma.project.deleteMany();
    await prisma.notification.deleteMany();
    await prisma.producerProfile.deleteMany();
    await prisma.talentProfile.deleteMany();
    await prisma.refreshToken.deleteMany();
    await prisma.auditLog.deleteMany();
    await prisma.user.deleteMany();
  }

  async function seed(): Promise<World> {
    const producerUser = await prisma.user.create({
      data: {
        phone: PHONES.producer,
        role: "PRODUCER",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    const producer = await prisma.producerProfile.create({
      data: {
        userId: producerUser.id,
        companyName: "Mizan Studios",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified: true,
      },
    });
    const talentUser = await prisma.user.create({
      data: {
        phone: PHONES.talent,
        role: "TALENT",
        roleConfirmedAt: new Date(),
        locale: "en",
      },
    });
    const talent = await prisma.talentProfile.create({
      data: {
        userId: talentUser.id,
        displayName: "Sara Test",
        dob: new Date("1995-06-15T00:00:00.000Z"),
        gender: "FEMALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR"],
        languages: ["ARABIC"],
        skills: [],
        dialects: [],
        openToTravel: false,
      },
    });
    const project = await prisma.project.create({
      data: {
        producerId: producer.id,
        title: "Open Call",
        type: "FILM",
        description: "A long enough description to satisfy the schema.",
        city: "Cairo",
        governorate: "Cairo",
        status: "PUBLISHED",
        shootStart: new Date("2031-03-10T08:00:00.000Z"),
        shootEnd: new Date("2031-03-12T18:00:00.000Z"),
      },
    });
    const role = await prisma.role.create({
      data: {
        projectId: project.id,
        title: "Lead",
        category: "ACTOR",
        requiredSkills: [],
        dialects: [],
        payStatus: "PAID",
        payAmountEgp: 5000,
        description: "A meaty role with several primary scenes.",
      },
    });
    const application = await prisma.application.create({
      data: {
        roleId: role.id,
        talentId: talent.id,
        selectedMediaIds: [],
        status: "SUBMITTED",
      },
    });

    const talentPair = await tokens.issuePair({
      userId: talentUser.id,
      role: "TALENT",
    });
    const producerPair = await tokens.issuePair({
      userId: producerUser.id,
      role: "PRODUCER",
    });
    return {
      talentId: talent.id,
      talentToken: talentPair.accessToken,
      producerToken: producerPair.accessToken,
      projectId: project.id,
      applicationId: application.id,
    };
  }

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    redis = ctx.app.get(RedisService);
    tokens = ctx.app.get(TokenService);
  });

  afterAll(async () => {
    await cleanup();
    await ctx.close();
  });

  beforeEach(async () => {
    await redis.getClient().flushdb();
    await cleanup();
  });

  describe("the tape routes", () => {
    it("404 as unknown routes, for the talent and for the producer", async () => {
      const w = await seed();

      for (const token of [w.talentToken, w.producerToken]) {
        for (const [method, route] of REMOVED_ROUTES) {
          const path = route.replace(":id", w.applicationId);
          const res = await request(server())
            [method](path)
            .set("Authorization", `Bearer ${token}`)
            .send({})
            .expect(404);
          // HTTP_404 is the router's answer: no controller is mounted there.
          expect({ route, code: res.body.code }).toEqual({
            route,
            code: "HTTP_404",
          });
        }
      }
    });

    it("refuses a TAPE upload presign at the DTO", async () => {
      const w = await seed();

      const res = await request(server())
        .post("/v1/media/upload-url")
        .set("Authorization", `Bearer ${w.talentToken}`)
        .send({
          kind: "VIDEO",
          contentType: "video/mp4",
          sizeBytes: 1_000_000,
          purpose: "TAPE",
        })
        .expect(400);

      expect(res.body.code).toBe("VALIDATION_FAILED");
    });
  });

  describe("the deprecated constant fields", () => {
    it("hasTape is false on the producer's applicant list and the talent's own list", async () => {
      const w = await seed();

      const producerList = await request(server())
        .get(`/v1/projects/${w.projectId}/applications`)
        .set("Authorization", `Bearer ${w.producerToken}`)
        .expect(200);
      const talentList = await request(server())
        .get("/v1/applications/me")
        .set("Authorization", `Bearer ${w.talentToken}`)
        .expect(200);

      const items = [
        ...(producerList.body.items as unknown[]),
        ...(talentList.body.items as unknown[]),
      ];
      expect(items).toHaveLength(2);
      for (const item of items) {
        expect(item).toHaveProperty("hasTape", false);
        expect(OldApplicationHasTape.safeParse(item).error).toBeUndefined();
      }
    });

    it("withTape is 0 on every role's stats", async () => {
      const w = await seed();

      const res = await request(server())
        .get(`/v1/projects/${w.projectId}/stats`)
        .set("Authorization", `Bearer ${w.producerToken}`)
        .expect(200);

      const roles = res.body.roles as unknown[];
      expect(roles).toHaveLength(1);
      for (const role of roles) {
        expect(role).toHaveProperty("withTape", 0);
        expect(OldRoleStatsWithTape.safeParse(role).error).toBeUndefined();
      }
    });

    it("tapesRequested is 0 on the hub counters", async () => {
      const w = await seed();

      const res = await request(server())
        .get("/v1/talents/me/hub")
        .set("Authorization", `Bearer ${w.talentToken}`)
        .expect(200);

      expect(res.body.counters).toHaveProperty("tapesRequested", 0);
      expect(OldHubCounters.safeParse(res.body.counters).error).toBeUndefined();
    });
  });

  describe("the dropped schema", () => {
    it("has no TapeRequest table, no tape enum and no tape columns", async () => {
      const rows = await prisma.$queryRaw<
        Array<{ table: string | null; statusType: bigint; columns: bigint }>
      >`
        SELECT
          to_regclass('public."TapeRequest"')::text AS "table",
          (SELECT count(*) FROM pg_type WHERE typname = 'TapeRequestStatus')
            AS "statusType",
          (SELECT count(*) FROM information_schema.columns
            WHERE table_schema = 'public'
              AND (table_name, column_name) IN
                (('Application', 'hasTape'), ('ClientLink', 'includeTapes')))
            AS "columns"`;
      expect(rows[0]).toEqual({
        table: null,
        statusType: BigInt(0),
        columns: BigInt(0),
      });
    });

    it("has no TAPE_* notification type", async () => {
      const rows = await prisma.$queryRaw<Array<{ value: string }>>`
        SELECT unnest(enum_range(NULL::"NotificationType"))::text AS value`;
      const values = rows.map((r) => r.value);
      expect(values).toContain("APPLICATION_SHORTLISTED");
      expect(values.filter((v) => v.startsWith("TAPE_"))).toEqual([]);
    });

    it("is not read or written anywhere in src, the seed or scripts", () => {
      // The purge job is the one place that still names the table: it reads
      // the keys from it on the deploy that drops it.
      const allowed = new Set([
        "src/ops/purge-tape-objects.ts",
        "src/ops/purge-tape-objects.spec.ts",
      ]);
      const offenders = ["src", "prisma/seed", "scripts"]
        .flatMap((dir) => tsFilesUnder(join(REPO_ROOT, dir)))
        .map((file) => file.slice(REPO_ROOT.length + 1))
        .filter((file) => !allowed.has(file))
        .filter((file) =>
          /tape_?request|TAPE_(REQUESTED|SUBMITTED|DECLINED|CANCELLED)|tapeModule|TAPE_RETENTION/i.test(
            readFileSync(join(REPO_ROOT, file), "utf8"),
          ),
        );
      expect(offenders).toEqual([]);
    });
  });

  describe("the purge job's queries", () => {
    it("answer 'gone' once the table is dropped", async () => {
      expect(await prismaTapeKeySource(prisma).tableExists()).toBe(false);
    });

    it("page the keys out of a TapeRequest table while one exists", async () => {
      // A stand-in with the columns the job reads, inside a transaction that
      // is rolled back, so the real schema never sees it.
      const rollback = new Error("rollback");
      const seen: unknown[] = [];
      await expect(
        prisma.$transaction(async (tx) => {
          await tx.$executeRaw`
            CREATE TABLE "TapeRequest" (
              "id" text PRIMARY KEY, "videoKey" text, "thumbKey" text)`;
          await tx.$executeRaw`
            INSERT INTO "TapeRequest" VALUES
              ('r1', 'talent/t1/tape/a.mp4', 'talent/t1/thumb/a.jpg'),
              ('r2', NULL, NULL),
              ('r3', 'talent/t2/tape/b.mp4', NULL)`;
          const source = prismaTapeKeySource(tx);
          seen.push(await source.tableExists());
          seen.push(await source.keysPage("", 1));
          seen.push(await source.keysPage("r1", 10));
          throw rollback;
        }),
      ).rejects.toBe(rollback);

      expect(seen).toEqual([
        true,
        [
          {
            id: "r1",
            videoKey: "talent/t1/tape/a.mp4",
            thumbKey: "talent/t1/thumb/a.jpg",
          },
        ],
        [{ id: "r3", videoKey: "talent/t2/tape/b.mp4", thumbKey: null }],
      ]);
      expect(await prismaTapeKeySource(prisma).tableExists()).toBe(false);
    });

    it("keep a key a media asset still points at", async () => {
      const w = await seed();
      await prisma.mediaAsset.create({
        data: {
          talentId: w.talentId,
          kind: "IMAGE",
          url: `https://media.test/talent/${w.talentId}/image/a.jpg`,
          thumbUrl: `https://media.test/talent/${w.talentId}/thumb/p.jpg`,
        },
      });

      const kept = await prismaTapeKeySource(prisma).referencedKeys([
        `talent/${w.talentId}/thumb/p.jpg`,
        `talent/${w.talentId}/image/a.jpg`,
        `talent/${w.talentId}/tape/v.mp4`,
      ]);

      expect([...kept].sort()).toEqual(
        [
          `talent/${w.talentId}/image/a.jpg`,
          `talent/${w.talentId}/thumb/p.jpg`,
        ].sort(),
      );
    });
  });
});
