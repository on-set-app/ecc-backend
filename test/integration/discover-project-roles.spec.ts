// =============================================================================
// Round 4 set 3 — a project's open roles for the talent Project page:
// GET /v1/discover/roles?projectId=…, the roles feed narrowed to one project.
//   - every open role of that project, in both sorts, and nothing else;
//   - closed roles and other projects' roles are left out;
//   - an unknown, unpublished or blocked producer's project gives an empty
//     page, not a 404;
//   - a saved search can't store projectId.
// =============================================================================
import request from "supertest";
import type { Server } from "node:http";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

interface Actor {
  readonly userId: string;
  readonly token: string;
}

describe("integration — a project's open roles for talent (round 4 set 3)", () => {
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

  function nextPhone(): string {
    phoneSeq += 1;
    return `+2015${String(phoneSeq).padStart(8, "0")}`;
  }

  async function makeTalent(): Promise<Actor & { talentId: string }> {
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
      },
    });
    const token = (await tokens.issuePair({ userId: user.id, role: "TALENT" }))
      .accessToken;
    return { userId: user.id, token, talentId: talent.id };
  }

  async function makeProducer(): Promise<string> {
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
      },
    });
    return producer.id;
  }

  async function makeProject(
    producerId: string,
    status: "PUBLISHED" | "PENDING_REVIEW" = "PUBLISHED",
  ): Promise<string> {
    const project = await prisma.project.create({
      data: {
        producerId,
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
    return project.id;
  }

  async function makeRole(
    projectId: string,
    data: { title?: string; closedAt?: Date } = {},
  ): Promise<string> {
    const role = await prisma.role.create({
      data: {
        projectId,
        title: data.title ?? "Role",
        headcount: 1,
        category: "ACTOR",
        categories: ["ACTOR"],
        requiredSkills: [],
        dialects: [],
        payStatus: "PAID",
        payAmountEgp: 5000,
        description: "A role description long enough.",
        ...(data.closedAt ? { closedAt: data.closedAt } : {}),
      },
    });
    return role.id;
  }

  async function rolesOf(
    actor: Actor,
    projectId: string,
    sort: "MATCH" | "NEWEST" = "MATCH",
  ): Promise<Array<{ id: string; project: { id: string } }>> {
    const res = await request(server)
      .get(
        `/v1/discover/roles?projectId=${encodeURIComponent(projectId)}&sort=${sort}&limit=50`,
      )
      .set("Authorization", `Bearer ${actor.token}`)
      .expect(200);
    return res.body.items;
  }

  it("lists every open role of the project, in both sorts, and nothing else", async () => {
    const talent = await makeTalent();
    const producerId = await makeProducer();
    const projectId = await makeProject(producerId);
    // More roles than a title search would reliably match.
    const open = [
      await makeRole(projectId, { title: "Lead" }),
      await makeRole(projectId, { title: "Mother" }),
      await makeRole(projectId, { title: "Waiter (background)" }),
    ];
    await makeRole(projectId, { title: "Cast", closedAt: new Date() });
    const otherProject = await makeProject(producerId);
    await makeRole(otherProject, { title: "Lead" });

    for (const sort of ["MATCH", "NEWEST"] as const) {
      const items = await rolesOf(talent, projectId, sort);
      expect(items.map((i) => i.id).sort()).toEqual([...open].sort());
      expect(new Set(items.map((i) => i.project.id))).toEqual(
        new Set([projectId]),
      );
    }
  });

  it("gives an empty page for an unknown or unpublished project", async () => {
    const talent = await makeTalent();
    const producerId = await makeProducer();
    const pending = await makeProject(producerId, "PENDING_REVIEW");
    await makeRole(pending);

    expect(await rolesOf(talent, "no-such-project")).toEqual([]);
    expect(await rolesOf(talent, pending)).toEqual([]);
  });

  it("gives an empty page for a producer the talent blocked", async () => {
    const talent = await makeTalent();
    const producerId = await makeProducer();
    const projectId = await makeProject(producerId);
    await makeRole(projectId);
    await prisma.talentProfile.update({
      where: { id: talent.talentId },
      data: { blockedProducers: [producerId] },
    });

    expect(await rolesOf(talent, projectId)).toEqual([]);
  });

  it("refuses projectId in a saved search", async () => {
    const talent = await makeTalent();
    await request(server)
      .post("/v1/talents/me/saved-searches")
      .set("Authorization", `Bearer ${talent.token}`)
      .send({ name: "One project", filters: { projectId: "p1" } })
      .expect(400);
  });
});
