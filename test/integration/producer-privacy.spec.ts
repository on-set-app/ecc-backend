import request from "supertest";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import {
  ENDED_SHOOT,
  TalentBlockFixtures,
  type BlockParty,
} from "../helpers/talent-block-fixtures";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// Profile phase B2 — producer privacy.
// -----------------------------------------------------------------------------
//   - bloodType, maritalStatus, educationLevel and allergies are ABSENT (not
//     null) from every non-owner talent payload: the profile by id and by
//     slug (producer, booked producer, admin, anonymous, another talent),
//     talent search rows, the applicant list and detail, the thread header,
//     and the client link (producer JSON and the public HTML page). The
//     owner's /v1/talents/me keeps all four.
//   - GET /v1/bookings/:id carries talentAllergies only for that booking's
//     producer while it is ACCEPTED (null when the talent listed none); the
//     key is absent on every other status, on a booking closed by a block,
//     on the talent's own read and on both lists. Another producer still
//     gets 404.
//   - End to end through the real endpoints (issue → accept → complete,
//     issue → accept → cancel, invitations, the producer's notifications):
//     no write response or read carries the keys or the value.
// =============================================================================

const PHONE_PREFIX = "+2010779452";
const MARKER = "B2-ALLERGY-MARKER";
const ALLERGIES = `${MARKER}: peanuts`;
const WITHHELD = [
  "bloodType",
  "maritalStatus",
  "educationLevel",
  "allergies",
] as const;

const NOTIFY_WAIT_MS = 5_000;
const POLL_MS = 25;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type SeedBookingStatus =
  | "ISSUED"
  | "ACCEPTED"
  | "DECLINED"
  | "CANCELLED"
  | "COMPLETED";

/** The four keys are not on the object at all. */
function expectWithheld(body: Record<string, unknown>): void {
  for (const key of WITHHELD) {
    expect(key in body).toBe(false);
    expect(body).not.toHaveProperty(key);
  }
}

/** Nothing in a payload (JSON or HTML) names the keys or carries the value. */
function expectNoTrace(payload: unknown): void {
  const text = typeof payload === "string" ? payload : JSON.stringify(payload);
  for (const key of WITHHELD) expect(text).not.toContain(`"${key}"`);
  expect(text).not.toContain(MARKER);
  expect(text).not.toContain("AB_NEG");
  expect(text).not.toContain("POSTGRADUATE");
}

describe("integration — producer privacy (profile phase B2)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let redis: RedisService;
  let seed: TalentBlockFixtures;
  let run = 0;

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
    run += 1;
  });

  async function searchingProducer(name: string): Promise<BlockParty> {
    const producer = await seed.producer(name);
    await prisma.producerProfile.update({
      where: { id: producer.profileId },
      data: { canSearchTalent: true },
    });
    return producer;
  }

  /** A PUBLIC adult talent with all four fields (and a slug) filled. */
  async function sensitiveTalent(): Promise<BlockParty & { slug: string }> {
    const name = `Privacy Talent ${run}`;
    const talent = await seed.talent(name);
    const slug = `b2-privacy-${run}-${Date.now()}`;
    await prisma.talentProfile.update({
      where: { id: talent.profileId },
      data: {
        slug,
        bloodType: "AB_NEG",
        maritalStatus: "MARRIED",
        educationLevel: "POSTGRADUATE",
        allergies: ALLERGIES,
        weightKg: 64,
        socialLinks: [
          { platform: "INSTAGRAM", url: "https://instagram.com/b2.talent" },
        ],
      },
    });
    return { ...talent, slug };
  }

  async function world() {
    const producer = await searchingProducer("Privacy Pictures");
    const other = await searchingProducer("Other Pictures");
    const talent = await sensitiveTalent();
    const otherTalent = await seed.talent("Plain Talent");
    const admin = await seed.user("ADMIN");
    return { producer, other, talent, otherTalent, admin };
  }

  // ---------------------------------------------------------------------------
  // Talent profile reads
  // ---------------------------------------------------------------------------
  describe("talent profile", () => {
    const paths = (t: { profileId: string; slug: string }) => [
      `/v1/public/talents/${t.profileId}`,
      `/v1/public/talents/by-slug/${t.slug}`,
      `/v1/talents/${t.profileId}`,
    ];

    it("gives a producer none of the four keys, by id and by slug", async () => {
      const w = await world();
      for (const path of paths(w.talent)) {
        const res = await http()
          .get(path)
          .set("Authorization", bearer(w.producer))
          .expect(200);
        expectWithheld(res.body);
        expectNoTrace(res.body);
        // A verified producer still gets weight; the other owner-only keys
        // keep their emitted-empty shape.
        expect(res.body.weightKg).toBe(64);
        expect(res.body).toHaveProperty("scars", null);
        expect(res.body).toHaveProperty("fears", []);
        expect(res.body.socialLinks).toEqual([]);
      }
    });

    it("gives an anonymous caller none of the four keys", async () => {
      const w = await world();
      for (const path of paths(w.talent)) {
        const res = await http().get(path).expect(200);
        expectWithheld(res.body);
        expectNoTrace(res.body);
        expect(res.body.weightKg).toBeNull();
      }
    });

    it("gives another talent none of the four keys", async () => {
      const w = await world();
      for (const path of paths(w.talent)) {
        const res = await http()
          .get(path)
          .set("Authorization", bearer(w.otherTalent))
          .expect(200);
        expectWithheld(res.body);
        expectNoTrace(res.body);
      }
    });

    it("gives an admin none of the four keys either (CASTING view)", async () => {
      const w = await world();
      for (const path of paths(w.talent)) {
        const res = await http()
          .get(path)
          .set("Authorization", bearer(w.admin))
          .expect(200);
        expectWithheld(res.body);
        expect(res.body.socialLinks).toHaveLength(1);
      }
    });

    it("gives a booked producer contact links but still none of the four keys", async () => {
      const w = await world();
      const role = await seed.project(w.producer.profileId, "Booked Shoot");
      const app = await seed.apply(role.roleId, w.talent.profileId, "BOOKED");
      await seed.offer(app, w.producer.profileId, "ACCEPTED");
      const res = await http()
        .get(`/v1/talents/${w.talent.profileId}`)
        .set("Authorization", bearer(w.producer))
        .expect(200);
      expect(res.body.socialLinks).toHaveLength(1);
      expectWithheld(res.body);
      expectNoTrace(res.body);
    });

    it("keeps all four, filled, on the owner's /v1/talents/me", async () => {
      const w = await world();
      const res = await http()
        .get("/v1/talents/me")
        .set("Authorization", bearer(w.talent))
        .expect(200);
      expect(res.body).toHaveProperty("bloodType", "AB_NEG");
      expect(res.body).toHaveProperty("maritalStatus", "MARRIED");
      expect(res.body).toHaveProperty("educationLevel", "POSTGRADUATE");
      expect(res.body).toHaveProperty("allergies", ALLERGIES);
    });

    it("keeps all four as null on the owner's view when unset", async () => {
      const w = await world();
      const res = await http()
        .get("/v1/talents/me")
        .set("Authorization", bearer(w.otherTalent))
        .expect(200);
      for (const key of WITHHELD) expect(res.body).toHaveProperty(key, null);
    });

    it("the owner's own read through the public path keeps all four", async () => {
      const w = await world();
      const res = await http()
        .get(`/v1/public/talents/${w.talent.profileId}`)
        .set("Authorization", bearer(w.talent))
        .expect(200);
      expect(res.body).toHaveProperty("allergies", ALLERGIES);
      expect(res.body).toHaveProperty("bloodType", "AB_NEG");
    });
  });

  // ---------------------------------------------------------------------------
  // Other producer-facing talent payloads
  // ---------------------------------------------------------------------------
  describe("other producer-facing payloads", () => {
    it("talent search rows carry none of the four keys", async () => {
      const w = await world();
      const res = await http()
        .get("/v1/talents")
        .query({ q: `Privacy Talent ${run}` })
        .set("Authorization", bearer(w.producer))
        .expect(200);
      const row = (res.body.items as { id: string }[]).find(
        (i) => i.id === w.talent.profileId,
      );
      expect(row).toBeDefined();
      expectWithheld(row as Record<string, unknown>);
      expectNoTrace(res.body);
    });

    it("the applicant list, applicant detail and thread carry none of them", async () => {
      const w = await world();
      const role = await seed.project(w.producer.profileId, "Applicants");
      const app = await seed.apply(
        role.roleId,
        w.talent.profileId,
        "SHORTLISTED",
      );
      const thread = await seed.thread(
        app.id,
        w.talent.profileId,
        w.producer.profileId,
      );

      const list = await http()
        .get(`/v1/projects/${role.projectId}/applications`)
        .set("Authorization", bearer(w.producer))
        .expect(200);
      expect(list.body.items).toHaveLength(1);
      expectWithheld(list.body.items[0].talent);
      expectNoTrace(list.body);

      const detail = await http()
        .get(`/v1/applications/${app.id}`)
        .set("Authorization", bearer(w.producer))
        .expect(200);
      expect(detail.body.talent.id).toBe(w.talent.profileId);
      expectWithheld(detail.body.talent);
      expectNoTrace(detail.body);

      // Book the talent on that application: the thread now carries the
      // ACCEPTED offer card (BookingView) for both sides.
      await prisma.application.update({
        where: { id: app.id },
        data: { status: "BOOKED" },
      });
      const offer = await seed.offer(app, w.producer.profileId, "ACCEPTED");
      await prisma.thread.update({
        where: { id: thread.id },
        data: { conversationStatus: "CONFIRMED" },
      });

      const booked = await http()
        .get(`/v1/applications/${app.id}`)
        .set("Authorization", bearer(w.producer))
        .expect(200);
      expect(booked.body.activeBookingId).toBe(offer.id);
      expectWithheld(booked.body.talent);
      expectNoTrace(booked.body);

      for (const reader of [w.producer, w.talent]) {
        const header = await http()
          .get(`/v1/threads/${thread.id}`)
          .set("Authorization", bearer(reader))
          .expect(200);
        expect(header.body.booking).not.toBeNull();
        expect(header.body.booking.id).toBe(offer.id);
        expect(header.body.booking.status).toBe("ACCEPTED");
        expect(header.body.booking).not.toHaveProperty("talentAllergies");
        expectNoTrace(header.body);
      }
    });

    it("the client link (producer JSON and public HTML) carries none of them", async () => {
      const w = await world();
      const role = await seed.project(w.producer.profileId, "Client Cut");
      await prisma.project.update({
        where: { id: role.projectId },
        data: { firstPublishedAt: new Date() },
      });
      const app = await seed.apply(
        role.roleId,
        w.talent.profileId,
        "SUBMITTED",
      );

      const created = await http()
        .post(`/v1/projects/${role.projectId}/client-links`)
        .set("Authorization", bearer(w.producer))
        .send({
          name: "Director cut",
          roleId: role.roleId,
          applicationIds: [app.id],
        })
        .expect(201);
      expectNoTrace(created.body);

      const detail = await http()
        .get(`/v1/client-links/${created.body.id}`)
        .set("Authorization", bearer(w.producer))
        .expect(200);
      expect(detail.body.entries).toHaveLength(1);
      expectWithheld(detail.body.entries[0]);
      expectNoTrace(detail.body);

      const page = await http()
        .get(new URL(created.body.url as string).pathname)
        .expect(200);
      expect(page.text).toContain(`Privacy Talent ${run}`);
      expectNoTrace(page.text);
      expect(page.text).not.toContain("peanuts");
    });
  });

  // ---------------------------------------------------------------------------
  // Booking detail: talentAllergies
  // ---------------------------------------------------------------------------
  describe("booking detail talentAllergies", () => {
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

    const producerRead = (producer: BlockParty, id: string) =>
      http().get(`/v1/bookings/${id}`).set("Authorization", bearer(producer));

    it("gives the booking's producer the allergies on ACCEPTED", async () => {
      const w = await world();
      const b = await booking(w.producer, w.talent, "ACCEPTED");
      const res = await producerRead(w.producer, b.id).expect(200);
      expect(res.body.status).toBe("ACCEPTED");
      expect(res.body).toHaveProperty("talentAllergies", ALLERGIES);
    });

    it("sends null (key present) on ACCEPTED when the talent listed none", async () => {
      const w = await world();
      const b = await booking(w.producer, w.otherTalent, "ACCEPTED");
      const res = await producerRead(w.producer, b.id).expect(200);
      expect("talentAllergies" in res.body).toBe(true);
      expect(res.body.talentAllergies).toBeNull();
    });

    it.each(["ISSUED", "DECLINED", "CANCELLED", "COMPLETED"] as const)(
      "leaves the key out on %s",
      async (status) => {
        const w = await world();
        const b = await booking(w.producer, w.talent, status);
        const res = await producerRead(w.producer, b.id).expect(200);
        expect(res.body.status).toBe(status);
        expect(res.body).not.toHaveProperty("talentAllergies");
        expect(JSON.stringify(res.body)).not.toContain(MARKER);
      },
    );

    it("leaves the key out of an ACCEPTED booking closed by a block", async () => {
      // The only ACCEPTED-and-closed state production reaches: a block
      // cancels ACCEPTED bookings without dates or with a shoot still to
      // come, and leaves a past shoot's booking ACCEPTED and closed.
      const w = await world();
      const b = await booking(w.producer, w.talent, "ACCEPTED", ENDED_SHOOT);
      const before = await producerRead(w.producer, b.id).expect(200);
      expect(before.body).toHaveProperty("talentAllergies", ALLERGIES);

      const blocked = await seed
        .block(w.talent, { producerId: w.producer.profileId })
        .expect(200);
      expect(blocked.body.cancelledBookings).toBe(0);

      const res = await producerRead(w.producer, b.id).expect(200);
      expect(res.body.status).toBe("ACCEPTED");
      expect(res.body.closed).toBe(true);
      expect(res.body).not.toHaveProperty("talentAllergies");
      expect(JSON.stringify(res.body)).not.toContain(MARKER);
    });

    it("leaves the key out of the talent's own read of the ACCEPTED booking", async () => {
      const w = await world();
      const b = await booking(w.producer, w.talent, "ACCEPTED");
      const res = await http()
        .get(`/v1/bookings/me/${b.id}`)
        .set("Authorization", bearer(w.talent))
        .expect(200);
      expect(res.body.status).toBe("ACCEPTED");
      expect(res.body).not.toHaveProperty("talentAllergies");
      expect(JSON.stringify(res.body)).not.toContain(MARKER);
    });

    it("leaves the key out of both lists", async () => {
      const w = await world();
      const b = await booking(w.producer, w.talent, "ACCEPTED");
      const forProducer = await http()
        .get("/v1/bookings")
        .set("Authorization", bearer(w.producer))
        .expect(200);
      const forTalent = await http()
        .get("/v1/bookings/me")
        .set("Authorization", bearer(w.talent))
        .expect(200);
      for (const body of [forProducer.body, forTalent.body]) {
        const item = (body.items as { id: string }[]).find(
          (i) => i.id === b.id,
        );
        expect(item).toBeDefined();
        expect(item).not.toHaveProperty("talentAllergies");
        expect(JSON.stringify(body)).not.toContain(MARKER);
      }
    });

    it("still answers another producer 404 on the booking", async () => {
      const w = await world();
      const b = await booking(w.producer, w.talent, "ACCEPTED");
      const res = await producerRead(w.other, b.id).expect(404);
      expect(JSON.stringify(res.body)).not.toContain(MARKER);
    });

    it("refuses the talent on the producer route", async () => {
      const w = await world();
      const b = await booking(w.producer, w.talent, "ACCEPTED");
      const res = await http()
        .get(`/v1/bookings/${b.id}`)
        .set("Authorization", bearer(w.talent));
      expect(res.status).toBe(403);
      expect(JSON.stringify(res.body)).not.toContain(MARKER);
    });

    it("refuses an unauthenticated caller", async () => {
      const w = await world();
      const b = await booking(w.producer, w.talent, "ACCEPTED");
      const res = await http().get(`/v1/bookings/${b.id}`);
      expect(res.status).toBe(401);
      expect(JSON.stringify(res.body)).not.toContain(MARKER);
    });
  });
  // ---------------------------------------------------------------------------
  // End-to-end guard: the real booking flow, invitations and notifications
  // ---------------------------------------------------------------------------
  describe("end-to-end guard", () => {
    /** The producer's inbox, once the accept notification has landed. */
    async function producerInbox(producer: BlockParty) {
      const deadline = Date.now() + NOTIFY_WAIT_MS;
      for (;;) {
        const res = await http()
          .get("/v1/notifications/me")
          .set("Authorization", bearer(producer))
          .expect(200);
        const items = res.body.items as { type: string }[];
        if (
          items.some((n) => n.type === "BOOKING_ACCEPTED") ||
          Date.now() > deadline
        ) {
          return res;
        }
        await sleep(POLL_MS);
      }
    }

    it("no write response, invitation read or notification carries them", async () => {
      const w = await world();
      const T = w.talent.profileId;
      // No shoot dates: a dateless project may be completed right away.
      const first = await seed.project(w.producer.profileId, "Live Flow");
      const second = await seed.role(first.projectId);
      const third = await seed.role(first.projectId);
      const a1 = await seed.apply(first.roleId, T, "SHORTLISTED");
      const a2 = await seed.apply(second.roleId, T, "SHORTLISTED");

      // issue → accept → complete
      const issued = await http()
        .post(`/v1/applications/${a1.id}/book`)
        .set("Authorization", bearer(w.producer))
        .send({ note: "See you on set" })
        .expect(201);
      expect(issued.body.status).toBe("ISSUED");
      expect(issued.body).not.toHaveProperty("talentAllergies");
      expectNoTrace(issued.body);

      const accepted = await http()
        .post(`/v1/bookings/${issued.body.id}/accept`)
        .set("Authorization", bearer(w.talent))
        .send({})
        .expect(200);
      expect(accepted.body.status).toBe("ACCEPTED");
      expect(accepted.body).not.toHaveProperty("talentAllergies");
      expectNoTrace(accepted.body);

      // The flow really reached the one state that reveals it.
      const detail = await http()
        .get(`/v1/bookings/${issued.body.id}`)
        .set("Authorization", bearer(w.producer))
        .expect(200);
      expect(detail.body).toHaveProperty("talentAllergies", ALLERGIES);

      const inbox = await producerInbox(w.producer);
      expect(
        (inbox.body.items as { type: string }[]).map((n) => n.type),
      ).toContain("BOOKING_ACCEPTED");
      expectNoTrace(inbox.body);

      const completed = await http()
        .post(`/v1/bookings/${issued.body.id}/complete`)
        .set("Authorization", bearer(w.producer))
        .send({})
        .expect(200);
      expect(completed.body.status).toBe("COMPLETED");
      expect(completed.body).not.toHaveProperty("talentAllergies");
      expectNoTrace(completed.body);

      // issue → accept → cancel
      const issued2 = await http()
        .post(`/v1/applications/${a2.id}/book`)
        .set("Authorization", bearer(w.producer))
        .send({})
        .expect(201);
      expectNoTrace(issued2.body);
      await http()
        .post(`/v1/bookings/${issued2.body.id}/accept`)
        .set("Authorization", bearer(w.talent))
        .send({})
        .expect(200);
      const cancelled = await http()
        .post(`/v1/bookings/${issued2.body.id}/cancel`)
        .set("Authorization", bearer(w.producer))
        .send({ reason: "Schedule moved" })
        .expect(200);
      expect(cancelled.body.status).toBe("CANCELLED");
      expect(cancelled.body).not.toHaveProperty("talentAllergies");
      expectNoTrace(cancelled.body);

      // Invitations: the invite, the invite sheet and the sent list.
      const invited = await http()
        .post("/v1/invitations")
        .set("Authorization", bearer(w.producer))
        .send({ roleId: third.roleId, talentId: T })
        .expect(201);
      expectNoTrace(invited.body);

      const sheet = await http()
        .get("/v1/invitations/roles")
        .query({ talentId: T })
        .set("Authorization", bearer(w.producer))
        .expect(200);
      expect(sheet.body.talentId).toBe(T);
      expectNoTrace(sheet.body);

      const sent = await http()
        .get("/v1/invitations/sent")
        .query({ talentId: T })
        .set("Authorization", bearer(w.producer))
        .expect(200);
      expect((sent.body.items as { id: string }[]).map((i) => i.id)).toContain(
        invited.body.id,
      );
      expectNoTrace(sent.body);

      // And the producer's inbox once everything has happened.
      const finalInbox = await http()
        .get("/v1/notifications/me")
        .set("Authorization", bearer(w.producer))
        .expect(200);
      expectNoTrace(finalInbox.body);
    });
  });
});
