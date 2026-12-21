import request from "supertest";

import { BookingView } from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import {
  ENDED_SHOOT,
  TalentBlockFixtures,
  type BlockParty,
} from "../helpers/talent-block-fixtures";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// UX phase B3b — the producer's phone on the talent's booking.
// -----------------------------------------------------------------------------
//   - GET /v1/bookings/me/:id and the rows of GET /v1/bookings/me carry
//     producerPhone: the project owner's account phone while the booking is
//     ACCEPTED, null on every other status and on a booking closed by a
//     block (the talentAllergies rule, seen from the talent's side);
//   - the key is absent from the producer's reads (GET /v1/bookings/:id,
//     GET /v1/bookings) and from the talent's write responses;
//   - another talent still gets 404 on the booking.
// =============================================================================

const PHONE_PREFIX = "+2010775301";

type SeedBookingStatus =
  | "ISSUED"
  | "ACCEPTED"
  | "DECLINED"
  | "CANCELLED"
  | "COMPLETED";

describe("integration — producer phone on the talent's booking (UX phase B3b)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let redis: RedisService;
  let seed: TalentBlockFixtures;

  const http = () => request(ctx.app.getHttpServer());
  const bearer = (party: { token: string }) => `Bearer ${party.token}`;

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    redis = ctx.app.get(RedisService);
    seed = new TalentBlockFixtures(ctx.app, PHONE_PREFIX);
  });

  afterAll(async () => {
    await seed.cleanup();
    await ctx.close();
  });

  beforeEach(async () => {
    await redis.getClient().flushdb();
    await seed.cleanup();
  });

  async function world() {
    const producer = await seed.producer("Phone Pictures");
    const talent = await seed.talent("Phone Talent");
    const { phone } = await prisma.user.findUniqueOrThrow({
      where: { id: producer.userId },
      select: { phone: true },
    });
    return { producer, talent, phone: phone! };
  }

  /** One role, application and booking in `status` on a fresh project. */
  async function booking(
    producer: BlockParty,
    talent: BlockParty,
    status: SeedBookingStatus,
    shoot?: { start: Date; end: Date | null },
  ) {
    const role = await seed.project(
      producer.profileId,
      `Shoot ${status}`,
      shoot,
    );
    const booked = status === "ACCEPTED" || status === "COMPLETED";
    const app = await seed.apply(
      role.roleId,
      talent.profileId,
      booked ? "BOOKED" : "SHORTLISTED",
    );
    const now = new Date();
    return prisma.booking.create({
      data: {
        applicationId: app.id,
        roleId: app.roleId,
        talentId: talent.profileId,
        producerId: producer.profileId,
        status,
        agreedPayStatus: "PAID",
        agreedPayAmountEgp: 5000,
        ...(status !== "ISSUED" && status !== "DECLINED"
          ? { acceptedAt: now }
          : {}),
        ...(status === "DECLINED" ? { declinedAt: now } : {}),
        ...(status === "CANCELLED"
          ? { cancelledAt: now, cancelReasonCode: "PRODUCER" as const }
          : {}),
        ...(status === "COMPLETED" ? { completedAt: now } : {}),
      },
    });
  }

  const talentRead = (talent: BlockParty, id: string) =>
    http().get(`/v1/bookings/me/${id}`).set("Authorization", bearer(talent));

  async function talentListItem(talent: BlockParty, id: string) {
    const res = await http()
      .get("/v1/bookings/me")
      .set("Authorization", bearer(talent))
      .expect(200);
    const item = (res.body.items as { id: string }[]).find((i) => i.id === id);
    expect(item).toBeDefined();
    return item as Record<string, unknown>;
  }

  it("gives the booked talent the producer's phone on ACCEPTED, read and listed", async () => {
    const w = await world();
    const b = await booking(w.producer, w.talent, "ACCEPTED");

    const res = await talentRead(w.talent, b.id).expect(200);
    expect(res.body).toHaveProperty("producerPhone", w.phone);
    expect(BookingView.safeParse(res.body).success).toBe(true);
    expect(await talentListItem(w.talent, b.id)).toHaveProperty(
      "producerPhone",
      w.phone,
    );
  });

  it.each(["ISSUED", "DECLINED", "CANCELLED", "COMPLETED"] as const)(
    "sends null on %s",
    async (status) => {
      const w = await world();
      const b = await booking(w.producer, w.talent, status);

      const res = await talentRead(w.talent, b.id).expect(200);
      expect(res.body.status).toBe(status);
      expect(res.body).toHaveProperty("producerPhone", null);
      expect(await talentListItem(w.talent, b.id)).toHaveProperty(
        "producerPhone",
        null,
      );
      expect(JSON.stringify(res.body)).not.toContain(w.phone);
    },
  );

  it("sends null once the talent blocks the producer, like the allergies", async () => {
    // A block leaves a past shoot's ACCEPTED booking ACCEPTED, and closed.
    const w = await world();
    const b = await booking(w.producer, w.talent, "ACCEPTED", ENDED_SHOOT);
    const before = await talentRead(w.talent, b.id).expect(200);
    expect(before.body).toHaveProperty("producerPhone", w.phone);

    const blocked = await seed
      .block(w.talent, { producerId: w.producer.profileId })
      .expect(200);
    expect(blocked.body.cancelledBookings).toBe(0);

    const res = await talentRead(w.talent, b.id).expect(200);
    expect(res.body.status).toBe("ACCEPTED");
    expect(res.body.closed).toBe(true);
    expect(res.body).toHaveProperty("producerPhone", null);
    expect(await talentListItem(w.talent, b.id)).toHaveProperty(
      "producerPhone",
      null,
    );
  });

  it("leaves the key out of the producer's reads", async () => {
    const w = await world();
    const b = await booking(w.producer, w.talent, "ACCEPTED");

    const one = await http()
      .get(`/v1/bookings/${b.id}`)
      .set("Authorization", bearer(w.producer))
      .expect(200);
    expect(one.body).not.toHaveProperty("producerPhone");

    const list = await http()
      .get("/v1/bookings")
      .set("Authorization", bearer(w.producer))
      .expect(200);
    const item = (list.body.items as { id: string }[]).find(
      (i) => i.id === b.id,
    );
    expect(item).toBeDefined();
    expect(item).not.toHaveProperty("producerPhone");
  });

  it("leaves the key out of the talent's accept response", async () => {
    const w = await world();
    const b = await booking(w.producer, w.talent, "ISSUED");
    const accepted = await http()
      .post(`/v1/bookings/${b.id}/accept`)
      .set("Authorization", bearer(w.talent))
      .send({})
      .expect(200);
    expect(accepted.body.status).toBe("ACCEPTED");
    expect(accepted.body).not.toHaveProperty("producerPhone");

    // The detail read that follows carries it.
    const res = await talentRead(w.talent, b.id).expect(200);
    expect(res.body).toHaveProperty("producerPhone", w.phone);
  });

  it("answers another talent 404 on the booking", async () => {
    const w = await world();
    const other = await seed.talent("Other Talent");
    const b = await booking(w.producer, w.talent, "ACCEPTED");
    const res = await talentRead(other, b.id).expect(404);
    expect(JSON.stringify(res.body)).not.toContain(w.phone);
  });
});
