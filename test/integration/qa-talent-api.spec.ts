// =============================================================================
// QA 2026-11-02 — backend pieces the ON-SET talent screens need.
// -----------------------------------------------------------------------------
//   - The owner view carries blockedProducerIds; no other view does.
//   - ThreadView.counterparty.profileId is the other side's PROFILE id.
//   - Accepting an offer cancels the application's open tape request in the
//     same transaction, and never touches an already-answered one.
//   - The apply response returns the stored (redacted) note.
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

interface ProducerActor extends Actor {
  readonly producerId: string;
}

interface TalentActor extends Actor {
  readonly talentId: string;
}

describe("integration — QA talent API pieces", () => {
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
    // Event listeners from the previous test (notifications, system lines)
    // can still be writing after its responses; a TRUNCATE that collides
    // with them is a test-cleanup deadlock, not a product one. Retry it.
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

  // ===========================================================================
  // Fixtures
  // ===========================================================================

  function nextPhone(): string {
    phoneSeq += 1;
    return `+2011${String(phoneSeq).padStart(8, "0")}`;
  }

  async function makeProducer(): Promise<ProducerActor> {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        role: "PRODUCER",
        roleConfirmedAt: new Date(),
        locale: "ar",
      },
    });
    const producer = await prisma.producerProfile.create({
      data: {
        userId: user.id,
        companyName: "Studio",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified: true,
      },
    });
    const token = (
      await tokens.issuePair({ userId: user.id, role: "PRODUCER" })
    ).accessToken;
    return { userId: user.id, token, producerId: producer.id };
  }

  async function makeTalent(): Promise<TalentActor> {
    const user = await prisma.user.create({
      data: {
        phone: nextPhone(),
        role: "TALENT",
        roleConfirmedAt: new Date(),
        locale: "ar",
      },
    });
    const talent = await prisma.talentProfile.create({
      data: {
        userId: user.id,
        displayName: `Talent ${phoneSeq}`,
        dob: new Date("1995-06-15T00:00:00.000Z"),
        gender: "MALE",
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

  async function makeRole(producer: ProducerActor): Promise<string> {
    const project = await prisma.project.create({
      data: {
        producerId: producer.producerId,
        title: "Talent API Project",
        type: "FILM",
        description: "A long enough description to satisfy the schema.",
        city: "Cairo",
        governorate: "Cairo",
        status: "PUBLISHED",
      },
    });
    const role = await prisma.role.create({
      data: {
        projectId: project.id,
        title: "Lead",
        headcount: 1,
        gender: "MALE",
        category: "ACTOR",
        categories: ["ACTOR"],
        requiredSkills: [],
        dialects: [],
        payStatus: "PAID",
        payAmountEgp: 5000,
        description: "A role description long enough.",
      },
    });
    return role.id;
  }

  async function makeApplication(
    roleId: string,
    talent: TalentActor,
  ): Promise<string> {
    const app = await prisma.application.create({
      data: {
        roleId,
        talentId: talent.talentId,
        status: "SHORTLISTED",
        selectedMediaIds: [],
      },
    });
    return app.id;
  }

  async function makeTapeRequest(
    applicationId: string,
    talent: TalentActor,
    producer: ProducerActor,
    status: "REQUESTED" | "SUBMITTED" | "DECLINED" = "REQUESTED",
  ): Promise<string> {
    const row = await prisma.tapeRequest.create({
      data: {
        applicationId,
        talentId: talent.talentId,
        producerId: producer.producerId,
        instructions: "Read the attached scene",
        status,
        ...(status === "SUBMITTED" ? { submittedAt: new Date() } : {}),
        ...(status === "DECLINED" ? { declinedAt: new Date() } : {}),
      },
    });
    return row.id;
  }

  function as(actor: Actor) {
    return {
      get: (path: string) =>
        request(server).get(path).set("Authorization", `Bearer ${actor.token}`),
      post: (path: string, body: object = {}) =>
        request(server)
          .post(path)
          .set("Authorization", `Bearer ${actor.token}`)
          .send(body),
      patch: (path: string, body: object = {}) =>
        request(server)
          .patch(path)
          .set("Authorization", `Bearer ${actor.token}`)
          .send(body),
    };
  }

  // ===========================================================================
  // 1. Owner view: blockedProducerIds
  // ===========================================================================

  it("gives the owner their blocked producer ids, and no one else", async () => {
    const talent = await makeTalent();
    const blocked = await makeProducer();
    const viewer = await makeProducer();
    await prisma.producerProfile.update({
      where: { id: viewer.producerId },
      data: { canSearchTalent: true },
    });

    await as(talent)
      .post("/v1/talents/me/block", { producerId: blocked.producerId })
      .expect(200);

    const me = await as(talent).get("/v1/talents/me").expect(200);
    expect(me.body.blockedProducerIds).toEqual([blocked.producerId]);
    expect(me.body.gender).toBe("MALE");

    const patched = await as(talent)
      .patch("/v1/talents/me", { bio: "Stage and screen." })
      .expect(200);
    expect(patched.body.blockedProducerIds).toEqual([blocked.producerId]);

    const casting = await as(viewer)
      .get(`/v1/talents/${talent.talentId}`)
      .expect(200);
    expect(casting.body).not.toHaveProperty("blockedProducerIds");
    const anonymous = await request(server)
      .get(`/v1/talents/${talent.talentId}`)
      .expect(200);
    expect(anonymous.body).not.toHaveProperty("blockedProducerIds");

    await request(server)
      .delete(`/v1/talents/me/block/${blocked.producerId}`)
      .set("Authorization", `Bearer ${talent.token}`)
      .expect(204);
    const after = await as(talent).get("/v1/talents/me").expect(200);
    expect(after.body.blockedProducerIds).toEqual([]);
  });

  // ===========================================================================
  // 1b. N-07 Blocked accounts list + P-10 owner visibility
  // ===========================================================================

  it("lists the talent's own blocks newest first, without contact data", async () => {
    const talent = await makeTalent();
    const other = await makeTalent();
    const first = await makeProducer();
    const second = await makeProducer();
    await prisma.producerProfile.update({
      where: { id: second.producerId },
      data: { website: "https://second.example" },
    });

    await as(talent)
      .post("/v1/talents/me/block", { producerId: first.producerId })
      .expect(200);
    await as(talent)
      .post("/v1/talents/me/block", { producerId: second.producerId })
      .expect(200);

    const list = await as(talent).get("/v1/talents/me/blocks").expect(200);
    expect(
      list.body.items.map((i: { producerId: string }) => i.producerId),
    ).toEqual([second.producerId, first.producerId]);
    expect(Object.keys(list.body.items[0]).sort()).toEqual([
      "companyName",
      "companyType",
      "logoUrl",
      "producerId",
      "verified",
    ]);

    // Another talent sees only their own (empty) list.
    const otherList = await as(other).get("/v1/talents/me/blocks").expect(200);
    expect(otherList.body.items).toEqual([]);

    // Producers cannot call it.
    await as(first).get("/v1/talents/me/blocks").expect(403);

    await request(server)
      .delete(`/v1/talents/me/block/${second.producerId}`)
      .set("Authorization", `Bearer ${talent.token}`)
      .expect(204);
    const after = await as(talent).get("/v1/talents/me/blocks").expect(200);
    expect(
      after.body.items.map((i: { producerId: string }) => i.producerId),
    ).toEqual([first.producerId]);
  });

  it("gives the owner their visibility, and no one else", async () => {
    const talent = await makeTalent();
    const patched = await as(talent)
      .patch("/v1/talents/me/privacy", { visibility: "APPLICATIONS_ONLY" })
      .expect(200);
    expect(patched.body.visibility).toBe("APPLICATIONS_ONLY");
    const me = await as(talent).get("/v1/talents/me").expect(200);
    expect(me.body.visibility).toBe("APPLICATIONS_ONLY");

    await as(talent)
      .patch("/v1/talents/me/privacy", { visibility: "PUBLIC" })
      .expect(200);
    const anonymous = await request(server)
      .get(`/v1/talents/${talent.talentId}`)
      .expect(200);
    expect(anonymous.body).not.toHaveProperty("visibility");
  });

  it("saves hide-age and governorate-only, shows them to the owner, masks the public view", async () => {
    const talent = await makeTalent();
    const patched = await as(talent)
      .patch("/v1/talents/me/privacy", {
        hideAge: true,
        locationPrecision: "GOVERNORATE",
      })
      .expect(200);
    expect(patched.body.hideAge).toBe(true);
    expect(patched.body.locationPrecision).toBe("GOVERNORATE");
    expect(patched.body.ageAlwaysHidden).toBe(false);
    const me = await as(talent).get("/v1/talents/me").expect(200);
    expect(me.body.hideAge).toBe(true);
    expect(me.body.locationPrecision).toBe("GOVERNORATE");

    const anonymous = await request(server)
      .get(`/v1/talents/${talent.talentId}`)
      .expect(200);
    expect(anonymous.body.age).toBeNull();
    expect(anonymous.body.ageBucket).toBeNull();
    expect(anonymous.body.city).toBeNull();
    expect(anonymous.body).not.toHaveProperty("hideAge");
    expect(anonymous.body).not.toHaveProperty("locationPrecision");

    const back = await as(talent)
      .patch("/v1/talents/me/privacy", {
        hideAge: false,
        locationPrecision: "CITY",
      })
      .expect(200);
    expect(back.body.hideAge).toBe(false);
    expect(back.body.locationPrecision).toBe("CITY");
  });

  // ===========================================================================
  // 2. ThreadView counterparty.profileId
  // ===========================================================================

  it("names the counterparty's profile id on both sides of a thread", async () => {
    const producer = await makeProducer();
    const talent = await makeTalent();
    const roleId = await makeRole(producer);
    const applicationId = await makeApplication(roleId, talent);
    const thread = await prisma.thread.create({
      data: {
        applicationId,
        talentId: talent.talentId,
        producerId: producer.producerId,
      },
    });

    const forTalent = await as(talent)
      .get(`/v1/threads/${thread.id}`)
      .expect(200);
    expect(forTalent.body.counterparty.profileId).toBe(producer.producerId);

    const forProducer = await as(producer)
      .get(`/v1/threads/${thread.id}`)
      .expect(200);
    expect(forProducer.body.counterparty.profileId).toBe(talent.talentId);

    const inbox = await as(talent).get("/v1/threads/me").expect(200);
    expect(inbox.body.items[0].counterparty.profileId).toBe(
      producer.producerId,
    );
  });

  // ===========================================================================
  // 3. Accept cancels the open tape request
  // ===========================================================================

  it("accepting an offer cancels the application's open tape request only", async () => {
    const producer = await makeProducer();
    const talent = await makeTalent();
    const roleId = await makeRole(producer);
    const applicationId = await makeApplication(roleId, talent);
    const answered = await makeTapeRequest(
      applicationId,
      talent,
      producer,
      "SUBMITTED",
    );
    const open = await makeTapeRequest(applicationId, talent, producer);
    // Another application's open request must not move.
    const otherTalent = await makeTalent();
    const otherApp = await makeApplication(roleId, otherTalent);
    const otherOpen = await makeTapeRequest(otherApp, otherTalent, producer);

    const offer = await as(producer)
      .post(`/v1/applications/${applicationId}/book`)
      .expect(201);
    await as(talent).post(`/v1/bookings/${offer.body.id}/accept`).expect(200);

    const rows = await prisma.tapeRequest.findMany({
      select: { id: true, status: true, cancelledAt: true },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(open)?.status).toBe("CANCELLED");
    expect(byId.get(open)?.cancelledAt).not.toBeNull();
    expect(byId.get(answered)?.status).toBe("SUBMITTED");
    expect(byId.get(otherOpen)?.status).toBe("REQUESTED");

    // The talent's tape inbox no longer lists it.
    const inbox = await as(talent).get("/v1/tape-requests/me").expect(200);
    expect(
      (inbox.body.items as Array<{ id: string }>).map((i) => i.id),
    ).not.toContain(open);
  });

  it("a refused accept leaves the open tape request alone", async () => {
    const producer = await makeProducer();
    const talent = await makeTalent();
    const roleId = await makeRole(producer);
    const applicationId = await makeApplication(roleId, talent);
    const open = await makeTapeRequest(applicationId, talent, producer);
    const offer = await as(producer)
      .post(`/v1/applications/${applicationId}/book`)
      .expect(201);
    // The role fills before this talent accepts.
    await prisma.role.update({ where: { id: roleId }, data: { headcount: 0 } });

    const res = await as(talent).post(`/v1/bookings/${offer.body.id}/accept`);
    expect(res.status).toBe(409);
    const row = await prisma.tapeRequest.findUniqueOrThrow({
      where: { id: open },
    });
    expect(row.status).toBe("REQUESTED");
  });

  it("accept racing a tape decline: the rows agree whichever lands first", async () => {
    const producer = await makeProducer();
    const talent = await makeTalent();
    const roleId = await makeRole(producer);
    const applicationId = await makeApplication(roleId, talent);
    const open = await makeTapeRequest(applicationId, talent, producer);
    const offer = await as(producer)
      .post(`/v1/applications/${applicationId}/book`)
      .expect(201);

    const [accept, decline] = await Promise.all([
      as(talent).post(`/v1/bookings/${offer.body.id}/accept`),
      as(talent).post(`/v1/tape-requests/${open}/decline`, {}),
    ]);

    expect(accept.status).toBe(200);
    const row = await prisma.tapeRequest.findUniqueOrThrow({
      where: { id: open },
    });
    if (decline.status === 201) {
      expect(row.status).toBe("DECLINED");
    } else {
      expect(decline.status).toBe(409);
      expect(row.status).toBe("CANCELLED");
    }
  });

  // ===========================================================================
  // 4. Apply returns the stored, redacted note
  // ===========================================================================

  it("returns the stored, redacted note from apply", async () => {
    const producer = await makeProducer();
    const talent = await makeTalent();
    const roleId = await makeRole(producer);
    const raw = "Call me on 01012345678 to talk about the role";

    const res = await as(talent)
      .post(`/v1/roles/${roleId}/applications`, {
        note: raw,
        selectedMediaIds: [],
      })
      .expect(201);

    const stored = await prisma.application.findUniqueOrThrow({
      where: { id: res.body.id },
    });
    expect(res.body.note).toBe(stored.note);
    expect(res.body.note).not.toBe(raw);
    expect(res.body.note).not.toContain("01012345678");
  });
});
