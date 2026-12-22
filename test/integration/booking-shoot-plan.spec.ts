// =============================================================================
// Bookings and messages phase, end to end against a real Postgres:
//   PATCH /v1/bookings/:id/shoot-plan   producer, ACCEPTED: call time, prep notes
//   BookingView.callTime / prepNotes    both sides, every booking read
//   BookingView.threadId                the producer's and the talent's reads
//   ThreadView.lastMessageFrom{Id,Side} who wrote the last message
// =============================================================================
import request from "supertest";
import type { Server } from "node:http";

import type { Prisma } from "@prisma/client";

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

describe("integration — booking shoot plan, threadId and last sender", () => {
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
    withThread = true,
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
    // Shortlisting opens the thread (MessagingListener); seeded directly.
    if (withThread) {
      await prisma.thread.create({
        data: {
          applicationId: application.id,
          talentId: talent.talentId,
          producerId: producer.producerId,
        },
      });
    }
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

  async function acceptedBooking(withThread = true) {
    const producer = await makeProducer();
    const talent = await makeTalent();
    const { applicationId, projectId } = await shortlisted(
      producer,
      talent,
      new Date(Date.now() + 30 * DAY),
      withThread,
    );
    const issued = await book(producer, applicationId, {}).expect(201);
    await request(server)
      .post(`/v1/bookings/${issued.body.id}/accept`)
      .set(auth(talent.token))
      .send({})
      .expect(200);
    return {
      producer,
      talent,
      projectId,
      applicationId,
      bookingId: issued.body.id as string,
    };
  }

  const plan = (party: Party, id: string, body: object) =>
    request(server)
      .patch(`/v1/bookings/${id}/shoot-plan`)
      .set(auth(party.token))
      .send(body);

  // ---------------------------------------------------------------------------
  // The shoot plan
  // ---------------------------------------------------------------------------

  describe("the shoot plan", () => {
    it("the producer shares it on an ACCEPTED booking; both sides read it everywhere", async () => {
      const { producer, talent, bookingId } = await acceptedBooking();
      const res = await plan(producer, bookingId, {
        callTime: "2027-01-12T08:00:00+02:00",
        prepNotes:
          "  Bring neutral clothing.\nCall 0100 000 0000 on arrival.  ",
      }).expect(200);
      const expected = {
        status: "ACCEPTED",
        callTime: "2027-01-12T06:00:00.000Z",
        // Not redacted: once accepted, contact details are allowed.
        prepNotes: "Bring neutral clothing.\nCall 0100 000 0000 on arrival.",
      };
      expect(res.body).toMatchObject(expected);
      expect(
        (await talentRead(talent, bookingId).expect(200)).body,
      ).toMatchObject(expected);
      expect(
        (await producerRead(producer, bookingId).expect(200)).body,
      ).toMatchObject(expected);
      for (const [party, path] of [
        [talent, "/v1/bookings/me"],
        [producer, "/v1/bookings"],
      ] as const) {
        const list = await request(server)
          .get(path)
          .set(auth(party.token))
          .expect(200);
        expect(list.body.items[0]).toMatchObject(expected);
      }
    });

    it("changes one key at a time, and clears with null or an empty note", async () => {
      const { producer, talent, bookingId } = await acceptedBooking();
      await plan(producer, bookingId, {
        callTime: "2027-01-12T06:00:00Z",
        prepNotes: "Natural hair.",
      }).expect(200);
      await plan(producer, bookingId, {
        prepNotes: "Natural hair and makeup.",
      }).expect(200);
      expect((await talentRead(talent, bookingId)).body).toMatchObject({
        callTime: "2027-01-12T06:00:00.000Z",
        prepNotes: "Natural hair and makeup.",
      });
      await plan(producer, bookingId, {
        callTime: null,
        prepNotes: "  ",
      }).expect(200);
      expect((await talentRead(talent, bookingId)).body).toMatchObject({
        callTime: null,
        prepNotes: null,
      });
    });

    it("an offer not yet accepted, and a cancelled booking, answer 409", async () => {
      const producer = await makeProducer();
      const talent = await makeTalent();
      const { applicationId } = await shortlisted(producer, talent);
      const issued = await book(producer, applicationId, {}).expect(201);
      const res = await plan(producer, issued.body.id, { prepNotes: "x" });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe("BOOKING_INVALID_TRANSITION");

      const accepted = await acceptedBooking();
      await request(server)
        .post(`/v1/bookings/${accepted.bookingId}/cancel`)
        .set(auth(accepted.producer.token))
        .send({})
        .expect(200);
      expect(
        (await plan(accepted.producer, accepted.bookingId, { prepNotes: "x" }))
          .status,
      ).toBe(409);
    });

    it("only the booking's producer: the talent is refused and another producer finds nothing", async () => {
      const { talent, bookingId } = await acceptedBooking();
      expect((await plan(talent, bookingId, { prepNotes: "x" })).status).toBe(
        403,
      );
      const stranger = await makeProducer();
      expect((await plan(stranger, bookingId, { prepNotes: "x" })).status).toBe(
        404,
      );
      const row = await prisma.booking.findUniqueOrThrow({
        where: { id: bookingId },
      });
      expect([row.callTime, row.prepNotes]).toEqual([null, null]);
    });

    it("refuses a bad body with 400", async () => {
      const { producer, bookingId } = await acceptedBooking();
      for (const body of [
        {},
        { callTime: "8:00 AM" },
        { prepNotes: "x".repeat(1001) },
        { prepNotes: "x", location: "Giza" },
      ]) {
        const res = await plan(producer, bookingId, body);
        expect(res.status).toBe(400);
        expect(res.body.code).toBe("VALIDATION_FAILED");
      }
    });

    it("answers BOOKING_CLOSED once the talent has blocked the producer", async () => {
      const { producer, talent, bookingId } = await acceptedBooking();
      await prisma.talentProfile.update({
        where: { id: talent.talentId },
        data: { blockedProducers: [producer.producerId] },
      });
      const res = await plan(producer, bookingId, { prepNotes: "x" });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe("BOOKING_CLOSED");
    });
  });

  // ---------------------------------------------------------------------------
  // threadId on bookings
  // ---------------------------------------------------------------------------

  describe("threadId", () => {
    it("is the application's thread on every producer and talent booking read", async () => {
      const { producer, talent, applicationId, bookingId } =
        await acceptedBooking();
      const thread = await prisma.thread.findUniqueOrThrow({
        where: { applicationId },
      });
      const reads = [
        (await producerRead(producer, bookingId).expect(200)).body,
        (await talentRead(talent, bookingId).expect(200)).body,
        (
          await request(server)
            .get("/v1/bookings")
            .set(auth(producer.token))
            .expect(200)
        ).body.items[0],
        (
          await request(server)
            .get("/v1/bookings/me")
            .set(auth(talent.token))
            .expect(200)
        ).body.items[0],
        (await plan(producer, bookingId, { prepNotes: "x" }).expect(200)).body,
      ];
      for (const read of reads) expect(read.threadId).toBe(thread.id);
      // And it opens.
      await request(server)
        .get(`/v1/threads/${thread.id}`)
        .set(auth(producer.token))
        .expect(200);
    });

    it("is null when the application has no thread", async () => {
      const { producer, bookingId } = await acceptedBooking(false);
      expect(
        (await producerRead(producer, bookingId).expect(200)).body.threadId,
      ).toBeNull();
    });
  });

  // ---------------------------------------------------------------------------
  // Who sent the last message
  // ---------------------------------------------------------------------------

  describe("the last message's sender on the thread list", () => {
    const inbox = async (party: Party) =>
      (
        await request(server)
          .get("/v1/threads/me")
          .set(auth(party.token))
          .expect(200)
      ).body.items[0];
    const send = (party: Party, threadId: string, body: string) =>
      request(server)
        .post(`/v1/threads/${threadId}/messages`)
        .set(auth(party.token))
        .send({ body })
        .expect(201);

    it("is null after a SYSTEM line, then follows each side's message, for both readers", async () => {
      const { producer, talent, applicationId } = await acceptedBooking();
      const thread = await prisma.thread.findUniqueOrThrow({
        where: { applicationId },
      });
      // The accept was narrated as a SYSTEM line.
      for (const party of [producer, talent]) {
        expect(await inbox(party)).toMatchObject({
          lastMessageKind: "SYSTEM",
          lastMessageFromId: null,
          lastMessageFromSide: null,
        });
      }
      await send(talent, thread.id, "See you on set");
      for (const party of [producer, talent]) {
        expect(await inbox(party)).toMatchObject({
          lastMessageFromId: talent.userId,
          lastMessageFromSide: "TALENT",
        });
      }
      await send(producer, thread.id, "Great");
      for (const party of [producer, talent]) {
        expect(await inbox(party)).toMatchObject({
          lastMessageFromId: producer.userId,
          lastMessageFromSide: "PRODUCER",
        });
      }
      // The single-thread read carries it too.
      const one = await request(server)
        .get(`/v1/threads/${thread.id}`)
        .set(auth(talent.token))
        .expect(200);
      expect(one.body.lastMessageFromSide).toBe("PRODUCER");
    });
  });
});
