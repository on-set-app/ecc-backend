import request from "supertest";

import { HUB_INVITATION_LIMIT, HubView } from "@shared";
import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// GET /v1/talents/me/hub — counters.pendingInvitations (simplification, Today
// screen). `invitations` is capped at HUB_INVITATION_LIMIT; the app's
// "N invitations to apply" reads the uncapped count, which uses the same
// filter as the list: PENDING, role not closed, project not deleted.
// =============================================================================

const PHONES = {
  producer: "+201077910001",
  talent: "+201077910002",
};

describe("integration — hub pending invitation count", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let redis: RedisService;
  let tokens: TokenService;

  const server = () => ctx.app.getHttpServer();

  async function cleanup(): Promise<void> {
    await prisma.invitation.deleteMany();
    await prisma.role.deleteMany();
    await prisma.project.deleteMany();
    await prisma.notification.deleteMany();
    await prisma.producerProfile.deleteMany();
    await prisma.talentProfile.deleteMany();
    await prisma.refreshToken.deleteMany();
    await prisma.auditLog.deleteMany();
    await prisma.user.deleteMany();
  }

  async function seed(): Promise<{
    token: string;
    invite: (opts?: {
      closed?: boolean;
      deleted?: boolean;
      status?: "PENDING" | "DECLINED" | "ACCEPTED";
    }) => Promise<void>;
  }> {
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

    let n = 0;
    async function invite(
      opts: {
        closed?: boolean;
        deleted?: boolean;
        status?: "PENDING" | "DECLINED" | "ACCEPTED";
      } = {},
    ): Promise<void> {
      n += 1;
      const project = await prisma.project.create({
        data: {
          producerId: producer.id,
          title: `Project ${n}`,
          type: "FILM",
          description: "A long enough description to satisfy the schema.",
          city: "Cairo",
          governorate: "Cairo",
          status: "PUBLISHED",
          shootStart: new Date("2031-03-10T00:00:00.000Z"),
          shootEnd: new Date("2031-03-12T00:00:00.000Z"),
          deletedAt: opts.deleted ? new Date() : null,
        },
      });
      const role = await prisma.role.create({
        data: {
          projectId: project.id,
          title: `Role ${n}`,
          category: "ACTOR",
          requiredSkills: [],
          dialects: [],
          payStatus: "PAID",
          payAmountEgp: 5000,
          description: "A meaty role with several primary scenes.",
          closedAt: opts.closed ? new Date() : null,
        },
      });
      await prisma.invitation.create({
        data: {
          roleId: role.id,
          talentId: talent.id,
          producerId: producer.id,
          status: opts.status ?? "PENDING",
        },
      });
    }

    const pair = await tokens.issuePair({
      userId: talentUser.id,
      role: "TALENT",
    });
    return { token: pair.accessToken, invite };
  }

  async function hub(token: string): Promise<HubView> {
    const res = await request(server())
      .get("/v1/talents/me/hub")
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    return HubView.parse(res.body);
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

  it("counts every pending invitation past the list's cap", async () => {
    const w = await seed();
    const pending = HUB_INVITATION_LIMIT + 3;
    for (let i = 0; i < pending; i += 1) await w.invite();

    const body = await hub(w.token);

    expect(body.invitations).toHaveLength(HUB_INVITATION_LIMIT);
    expect(body.counters.pendingInvitations).toBe(pending);
  });

  it("uses the list's filter: answered, closed-role and deleted-project invitations don't count", async () => {
    const w = await seed();
    await w.invite();
    await w.invite();
    await w.invite({ status: "DECLINED" });
    await w.invite({ status: "ACCEPTED" });
    await w.invite({ closed: true });
    await w.invite({ deleted: true });

    const body = await hub(w.token);

    expect(body.invitations).toHaveLength(2);
    expect(body.counters.pendingInvitations).toBe(2);
  });

  it("is 0 with no invitations", async () => {
    const w = await seed();

    const body = await hub(w.token);

    expect(body.invitations).toHaveLength(0);
    expect(body.counters.pendingInvitations).toBe(0);
  });
});
