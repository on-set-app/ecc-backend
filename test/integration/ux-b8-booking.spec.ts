// =============================================================================
// UX phase B8 — offer and booking extras, end to end against a real Postgres.
//   POST /v1/applications/:id/book   + replyBy (Cairo day) and usageTerms
//   POST /v1/bookings/me/:id/confirm-attendance   talent, ACCEPTED, once
//   POST /v1/bookings/me/:id/complete             talent's "shoot done", once
// Both sides read the new keys; an old build's offer (without them) reads
// nulls; neither talent stamp moves the status, notifies, or unlocks rating.
// =============================================================================
import request from "supertest";
import type { Server } from "node:http";

import type { Prisma } from "@prisma/client";

import { toPlatformDay } from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

interface Party {
  userId: string;
  token: string;
}
interface Producer extends Party {
  producerId: string;
}
interface Talent extends Party {
  talentId: string;
}

const DAY = 86_400_000;
/** The Cairo day `offset` days from now, as the app would send it. */
const cairoDay = (offset: number) =>
  toPlatformDay(new Date(Date.now() + offset * DAY));

describe("integration — offer and booking extras (UX B8)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let tokens: TokenService;
  let server: Server;
  let seq = 0;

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

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function makeUser(
    role: "TALENT" | "PRODUCER",
    data: Partial<Prisma.UserUncheckedCreateInput> = {},
  ): Promise<Party> {
    seq += 1;
    const user = await prisma.user.create({
      data: {
        phone: `+2019${String(seq).padStart(8, "0")}`,
        role,
        roleConfirmedAt: new Date(),
        locale: "en",
        ...data,
      },
    });
    const pair = await tokens.issuePair({ userId: user.id, role });
    return { userId: user.id, token: pair.accessToken };
  }

  async function makeProducer(): Promise<Producer> {
    const user = await makeUser("PRODUCER");
    const profile = await prisma.producerProfile.create({
      data: {
        userId: user.userId,
        companyName: "Nile Studio",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified: true,
      },
    });
    return { ...user, producerId: profile.id };
  }

  async function makeTalent(): Promise<Talent> {
    const party = await makeUser("TALENT");
    const talent = await prisma.talentProfile.create({
      data: {
        userId: party.userId,
        displayName: `Talent ${seq}`,
        dob: new Date("1995-06-15T00:00:00.000Z"),
        gender: "FEMALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR"],
        languages: [],
        skills: [],
        dialects: [],
      },
    });
    return { ...party, talentId: talent.id };
  }

  /** A shortlisted application on a published role; shoot in 30 days. */
  async function shortlisted(
    producer: Producer,
    talent: Talent,
    shootStart: Date | null = new Date(Date.now() + 30 * DAY),
  ): Promise<{ applicationId: string; projectId: string }> {
    const project = await prisma.project.create({
      data: {
        producerId: producer.producerId,
        title: "Cairo Nights",
        type: "FILM",
        description: "A feature film shooting in Cairo next spring.",
        city: "Cairo",
        governorate: "Cairo",
        status: "PUBLISHED",
        rolesFrozen: true,
        shootStart,
        moderatedBy: "admin-user-id",
        moderatedAt: new Date(),
        roles: {
          create: {
            title: "Lead",
            category: "ACTOR",
            categories: ["ACTOR"],
            headcount: 1,
            gender: "FEMALE",
            ageMin: 25,
            ageMax: 40,
            payStatus: "PAID",
            payAmountEgp: 5000,
            description: "The lead role.",
          },
        },
      },
      include: { roles: true },
    });
    const application = await prisma.application.create({
      data: {
        talentId: talent.talentId,
        roleId: project.roles[0].id,
        selectedMediaIds: [],
        status: "SHORTLISTED",
      },
    });
    return { applicationId: application.id, projectId: project.id };
  }

  const book = (producer: Producer, applicationId: string, body: object) =>
    request(server)
      .post(`/v1/applications/${applicationId}/book`)
      .set(auth(producer.token))
      .send(body);

  const talentRead = (talent: Talent, id: string) =>
    request(server).get(`/v1/bookings/me/${id}`).set(auth(talent.token));
  const producerRead = (producer: Producer, id: string) =>
    request(server).get(`/v1/bookings/${id}`).set(auth(producer.token));

  const confirm = (party: Party, id: string, body: object = {}) =>
    request(server)
      .post(`/v1/bookings/me/${id}/confirm-attendance`)
      .set(auth(party.token))
      .send(body);
  const talentComplete = (party: Party, id: string, body: object = {}) =>
    request(server)
      .post(`/v1/bookings/me/${id}/complete`)
      .set(auth(party.token))
      .send(body);

  async function acceptedBooking(
    shootStart: Date | null = new Date(Date.now() + 30 * DAY),
  ) {
    const producer = await makeProducer();
    const talent = await makeTalent();
    const { applicationId, projectId } = await shortlisted(
      producer,
      talent,
      shootStart,
    );
    const issued = await book(producer, applicationId, {}).expect(201);
    await request(server)
      .post(`/v1/bookings/${issued.body.id}/accept`)
      .set(auth(talent.token))
      .send({})
      .expect(200);
    return { producer, talent, projectId, bookingId: issued.body.id as string };
  }

  // ---------------------------------------------------------------------------
  // replyBy and usageTerms on the offer
  // ---------------------------------------------------------------------------

  describe("the offer's reply-by day and usage terms", () => {
    it("stores both and shows them to both sides", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const { applicationId } = await shortlisted(producer, talent);
      const replyBy = cairoDay(5);
      const res = await book(producer, applicationId, {
        replyBy,
        usageTerms: "  Web and TV in Egypt,\nfor two years.  ",
      });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({
        replyBy,
        replyByPassed: false,
        usageTerms: "Web and TV in Egypt,\nfor two years.",
        talentAttendanceConfirmedAt: null,
        talentCompletedAt: null,
      });
      const id = res.body.id as string;
      for (const read of [
        await talentRead(talent, id).expect(200),
        await producerRead(producer, id).expect(200),
      ]) {
        expect(read.body).toMatchObject({
          replyBy,
          replyByPassed: false,
          usageTerms: "Web and TV in Egypt,\nfor two years.",
        });
      }
      // The talent's list carries them too.
      const list = await request(server)
        .get("/v1/bookings/me")
        .set(auth(talent.token))
        .expect(200);
      expect(list.body.items[0]).toMatchObject({ replyBy });
      const row = await prisma.booking.findUniqueOrThrow({ where: { id } });
      expect(row.replyBy?.toISOString()).toBe(`${replyBy}T00:00:00.000Z`);
    });

    it("an old build's offer without them reads nulls on both sides", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const { applicationId } = await shortlisted(producer, talent);
      const res = await book(producer, applicationId, { note: "See you" });
      expect(res.status).toBe(201);
      for (const read of [
        await talentRead(talent, res.body.id).expect(200),
        await producerRead(producer, res.body.id).expect(200),
      ]) {
        expect(read.body).toMatchObject({
          replyBy: null,
          replyByPassed: false,
          usageTerms: null,
          talentAttendanceConfirmedAt: null,
          talentCompletedAt: null,
        });
      }
    });

    it("accepts today and the shoot's first day", async () => {
      for (const [replyBy, shoot] of [
        [cairoDay(0), new Date(Date.now() + 30 * DAY)],
        [cairoDay(10), new Date(`${cairoDay(10)}T00:00:00.000Z`)],
      ] as const) {
        const producer = await makeProducer();
        const talent = await makeTalent();
        const { applicationId } = await shortlisted(producer, talent, shoot);
        const res = await book(producer, applicationId, { replyBy });
        expect(res.status).toBe(201);
        expect(res.body.replyBy).toBe(replyBy);
      }
    });

    it.each([
      ["a past day", () => ({ replyBy: cairoDay(-1) })],
      ["a day after the shoot starts", () => ({ replyBy: cairoDay(31) })],
      ["a datetime", () => ({ replyBy: new Date().toISOString() })],
      ["a non-date", () => ({ replyBy: "2027-02-30" })],
      ["terms over 1000", () => ({ usageTerms: "x".repeat(1001) })],
    ])("400s %s and stores nothing", async (_label, body) => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const { applicationId } = await shortlisted(producer, talent);
      const res = await book(producer, applicationId, body());
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("VALIDATION_FAILED");
      expect(res.body.params.field ?? JSON.stringify(res.body)).toMatch(
        /replyBy|usageTerms/,
      );
      expect(await prisma.booking.count()).toBe(0);
    });

    it("redacts contact details and strips invisible characters in the terms", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const { applicationId } = await shortlisted(producer, talent);
      const res = await book(producer, applicationId, {
        usageTerms: "Online only.\u202E Questions: 01011122233",
      });
      expect(res.status).toBe(201);
      expect(res.body.usageTerms).toBe("Online only. Questions: [hidden]");
    });

    it("blank terms are not set", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const { applicationId } = await shortlisted(producer, talent);
      const res = await book(producer, applicationId, {
        usageTerms: "  \u200B ",
      });
      expect(res.status).toBe(201);
      expect(res.body.usageTerms).toBeNull();
    });

    it("flags a reply-by day that has passed, and the offer still works", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const { applicationId } = await shortlisted(producer, talent);
      const issued = await book(producer, applicationId, {
        replyBy: cairoDay(2),
      }).expect(201);
      // Rewind the stored day, as if two days had gone by.
      await prisma.booking.update({
        where: { id: issued.body.id },
        data: { replyBy: new Date(`${cairoDay(-1)}T00:00:00.000Z`) },
      });
      const read = await talentRead(talent, issued.body.id).expect(200);
      expect(read.body).toMatchObject({
        replyBy: cairoDay(-1),
        replyByPassed: true,
        status: "ISSUED",
      });
      // Informational only: accepting after it still works.
      await request(server)
        .post(`/v1/bookings/${issued.body.id}/accept`)
        .set(auth(talent.token))
        .send({})
        .expect(200);
    });
  });

  // ---------------------------------------------------------------------------
  // confirm-attendance
  // ---------------------------------------------------------------------------

  describe("POST /v1/bookings/me/:id/confirm-attendance", () => {
    it("stamps an ACCEPTED booking once, shown to both sides, no notification", async () => {
      const { producer, talent, bookingId } = await acceptedBooking();
      const bellBefore = await prisma.notification.count({
        where: { userId: producer.userId },
      });
      const first = await confirm(talent, bookingId);
      expect(first.status).toBe(200);
      expect(first.body.status).toBe("ACCEPTED");
      expect(first.body.talentAttendanceConfirmedAt).toEqual(
        expect.any(String),
      );

      const again = await confirm(talent, bookingId);
      expect(again.status).toBe(200);
      expect(again.body.talentAttendanceConfirmedAt).toBe(
        first.body.talentAttendanceConfirmedAt,
      );

      const seen = await producerRead(producer, bookingId).expect(200);
      expect(seen.body.talentAttendanceConfirmedAt).toBe(
        first.body.talentAttendanceConfirmedAt,
      );
      expect(
        await prisma.notification.count({ where: { userId: producer.userId } }),
      ).toBe(bellBefore);
    });

    it("409s an ISSUED offer with the invalid-transition error", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const { applicationId } = await shortlisted(producer, talent);
      const issued = await book(producer, applicationId, {}).expect(201);
      const res = await confirm(talent, issued.body.id);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("BOOKING_INVALID_TRANSITION");
    });

    it("404s another talent's booking and an unknown one; 403s a producer", async () => {
      const { producer, bookingId } = await acceptedBooking();
      const stranger = await makeTalent();
      await confirm(stranger, bookingId).expect(404);
      await confirm(stranger, "no-such-booking").expect(404);
      await confirm(producer, bookingId).expect(403);
      expect(
        (await prisma.booking.findUniqueOrThrow({ where: { id: bookingId } }))
          .talentAttendanceConfirmedAt,
      ).toBeNull();
    });

    it("400s a body with unknown keys", async () => {
      const { talent, bookingId } = await acceptedBooking();
      await confirm(talent, bookingId, { at: "now" }).expect(400);
    });
  });

  // ---------------------------------------------------------------------------
  // talent complete
  // ---------------------------------------------------------------------------

  describe("POST /v1/bookings/me/:id/complete", () => {
    async function shootOver(projectId: string) {
      await prisma.project.update({
        where: { id: projectId },
        data: {
          shootStart: new Date(Date.now() - 5 * DAY),
          shootEnd: new Date(Date.now() - 2 * DAY),
        },
      });
    }

    it("records talentCompletedAt once; the status and rating stay the producer's", async () => {
      const { producer, talent, projectId, bookingId } =
        await acceptedBooking();
      await shootOver(projectId);

      const first = await talentComplete(talent, bookingId);
      expect(first.status).toBe(200);
      expect(first.body).toMatchObject({
        status: "ACCEPTED",
        completedAt: null,
        talentCompletedAt: expect.any(String),
      });
      const again = await talentComplete(talent, bookingId).expect(200);
      expect(again.body.talentCompletedAt).toBe(first.body.talentCompletedAt);

      const seen = await producerRead(producer, bookingId).expect(200);
      expect(seen.body).toMatchObject({
        status: "ACCEPTED",
        talentCompletedAt: first.body.talentCompletedAt,
      });

      // Rating still waits for COMPLETED.
      const rating = await request(server)
        .post(`/v1/bookings/${bookingId}/rating`)
        .set(auth(talent.token))
        .send({ score: 5 });
      expect(rating.status).toBe(403);
      expect(rating.body.code).toBe("REVIEW_NOT_ELIGIBLE");

      // The producer's complete is unchanged and still works.
      const done = await request(server)
        .post(`/v1/bookings/${bookingId}/complete`)
        .set(auth(producer.token))
        .send({})
        .expect(200);
      expect(done.body).toMatchObject({
        status: "COMPLETED",
        talentCompletedAt: first.body.talentCompletedAt,
      });
      // A retry after the producer completed still answers the first time.
      const late = await talentComplete(talent, bookingId);
      expect(late.status).toBe(200);
      expect(late.body.talentCompletedAt).toBe(first.body.talentCompletedAt);
    });

    it("409s before the shoot is over (the producer's date rule)", async () => {
      const { talent, bookingId } = await acceptedBooking();
      const res = await talentComplete(talent, bookingId);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("BOOKING_INVALID_TRANSITION");
      expect(res.body.params.shootEnd).toEqual(expect.any(String));
    });

    it("allows a project without dates", async () => {
      const { talent, bookingId } = await acceptedBooking(null);
      const res = await talentComplete(talent, bookingId);
      expect(res.status).toBe(200);
      expect(res.body.talentCompletedAt).toEqual(expect.any(String));
    });

    it("409s an ISSUED offer; 404s another talent's booking; 403s a producer", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const { applicationId } = await shortlisted(producer, talent, null);
      const issued = await book(producer, applicationId, {}).expect(201);
      const res = await talentComplete(talent, issued.body.id);
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("BOOKING_INVALID_TRANSITION");

      const stranger = await makeTalent();
      await talentComplete(stranger, issued.body.id).expect(404);
      await talentComplete(producer, issued.body.id).expect(403);
    });

    it("parallel calls keep one time", async () => {
      const { talent, bookingId } = await acceptedBooking(null);
      const results = await Promise.all(
        Array.from({ length: 4 }, () => talentComplete(talent, bookingId)),
      );
      expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
      const stamps = new Set(results.map((r) => r.body.talentCompletedAt));
      expect(stamps.size).toBe(1);
    });
  });
});
