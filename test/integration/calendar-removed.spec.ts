import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import request from "supertest";
import { z } from "zod";

import { HubView, NO_CONFLICT } from "@shared";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TokenService } from "../../src/modules/auth/tokens/token.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// Round 4 set 2 (S2-C) — the Calendar is gone.
// -----------------------------------------------------------------------------
// The owner removed the talent calendar (blocked days) and the schedule clash
// checks built on it. Two things are pinned here:
//
//   1. The calendar routes no longer exist — a plain router 404 (HTTP_404),
//      not a NOT_FOUND from a controller that is still mounted.
//   2. The four views that carried a computed `conflict` still carry the
//      field until the app stops reading it: mobile main still parses it
//      (HubInvitation.conflict is required there). It is a constant: null on
//      the nullable fields, `{status: "NONE", items: []}` on the hub card.
//   3. The TalentUnavailableDay table is gone (kept one release so the
//      revision before set 2 could finish its rollout, then dropped by
//      20261217100000_drop_talent_unavailable_day), and nothing in this build
//      reads or writes it.
//   4. What the server sends still parses with the round-4 TestFlight build's
//      own conflict schemas, frozen below as they were at 7afbe1b.
//
// The world is built so the old checker WOULD have reported a clash: the
// talent holds an ACCEPTED booking on a shoot that overlaps every role they
// are offered or invited to. A constant answer here is the proof that nothing
// still computes one.
// =============================================================================

const PHONES = {
  producer: "+201077900001",
  talent: "+201077900002",
};

const CALENDAR_ROUTE = "/v1/talents/me/unavailable-days";

const REPO_ROOT = join(__dirname, "..", "..");

// -----------------------------------------------------------------------------
// FROZEN — the round-4 TestFlight build's conflict schemas, copied verbatim
// from 7afbe1b: src/shared/dto/availability.ts (CalendarDay, ConflictItem,
// ConflictInfo), the enums they used (src/shared/enums/index.ts) and the day
// pattern (src/shared/constants/schedule.ts). They stand for the app already
// on phones: never edit them to match the server. Delete them with the
// `conflict` field next release.
// -----------------------------------------------------------------------------
const OLD_CALENDAR_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const OldConflictKindValues = ["BOOKING", "BLOCKED_DAY"] as const;
const OldConflictCheckValues = ["NONE", "CONFLICT", "UNKNOWN"] as const;

const OldCalendarDay = z
  .string()
  .trim()
  .regex(OLD_CALENDAR_DAY_PATTERN, "must be a YYYY-MM-DD date")
  .refine((value) => {
    const [y, m, d] = value.split("-").map(Number);
    const parsed = new Date(Date.UTC(y, m - 1, d));
    return (
      parsed.getUTCFullYear() === y &&
      parsed.getUTCMonth() === m - 1 &&
      parsed.getUTCDate() === d
    );
  }, "must be a real calendar date");

const OldConflictItem = z.object({
  kind: z.enum(OldConflictKindValues),
  bookingId: z.string().nullable(),
  projectId: z.string().nullable(),
  projectTitle: z.string().nullable(),
  start: OldCalendarDay,
  end: OldCalendarDay,
});

const OldConflictInfo = z.object({
  status: z.enum(OldConflictCheckValues),
  items: z.array(OldConflictItem),
});

// How the old views declared the field: required on the hub card, a required
// but nullable key on the discover row, role detail, booking and invitation.
const OldHubInvitationConflict = z.object({ conflict: OldConflictInfo });
const OldNullableConflict = z.object({ conflict: OldConflictInfo.nullable() });

/** Every .ts file under `dir`, recursively. */
function tsFilesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return tsFilesUnder(path);
    return name.endsWith(".ts") ? [path] : [];
  });
}

interface World {
  talentToken: string;
  offerBookingId: string;
  invitationId: string;
  offerProjectId: string;
}

describe("integration — calendar removed (round 4 set 2)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let redis: RedisService;
  let tokens: TokenService;

  const server = () => ctx.app.getHttpServer();

  async function cleanup(): Promise<void> {
    await prisma.invitation.deleteMany();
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

    async function project(title: string, start: string, end: string) {
      return prisma.project.create({
        data: {
          producerId: producer.id,
          title,
          type: "FILM",
          description: "A long enough description to satisfy the schema.",
          city: "Cairo",
          governorate: "Cairo",
          status: "PUBLISHED",
          shootStart: new Date(`${start}T08:00:00.000Z`),
          shootEnd: new Date(`${end}T18:00:00.000Z`),
        },
      });
    }
    async function role(projectId: string, title: string) {
      return prisma.role.create({
        data: {
          projectId,
          title,
          category: "ACTOR",
          requiredSkills: [],
          dialects: [],
          payStatus: "PAID",
          payAmountEgp: 5000,
          description: "A meaty role with several primary scenes.",
        },
      });
    }

    // The commitment the old checker would have clashed with: an ACCEPTED
    // booking on a shoot running 10–20 March.
    const booked = await project("Booked Shoot", "2031-03-10", "2031-03-20");
    const bookedRole = await role(booked.id, "Lead");
    const bookedApp = await prisma.application.create({
      data: {
        roleId: bookedRole.id,
        talentId: talent.id,
        selectedMediaIds: [],
        status: "BOOKED",
      },
    });
    await prisma.booking.create({
      data: {
        applicationId: bookedApp.id,
        roleId: bookedRole.id,
        talentId: talent.id,
        producerId: producer.id,
        status: "ACCEPTED",
        agreedPayStatus: "PAID",
        agreedPayAmountEgp: 5000,
        acceptedAt: new Date(),
      },
    });

    // A second shoot, 12–14 March: inside the first one on every day.
    const offer = await project(
      "Overlapping Shoot",
      "2031-03-12",
      "2031-03-14",
    );
    const offerRole = await role(offer.id, "Supporting");
    const offerApp = await prisma.application.create({
      data: {
        roleId: offerRole.id,
        talentId: talent.id,
        selectedMediaIds: [],
        status: "SHORTLISTED",
      },
    });
    const offerBooking = await prisma.booking.create({
      data: {
        applicationId: offerApp.id,
        roleId: offerRole.id,
        talentId: talent.id,
        producerId: producer.id,
        status: "ISSUED",
        agreedPayStatus: "PAID",
        agreedPayAmountEgp: 5000,
      },
    });
    const invitedRole = await role(offer.id, "Cameo");
    const invitation = await prisma.invitation.create({
      data: {
        roleId: invitedRole.id,
        talentId: talent.id,
        producerId: producer.id,
      },
    });

    const talentPair = await tokens.issuePair({
      userId: talentUser.id,
      role: "TALENT",
    });
    return {
      talentToken: talentPair.accessToken,
      offerBookingId: offerBooking.id,
      invitationId: invitation.id,
      offerProjectId: offer.id,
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

  describe("the calendar routes", () => {
    it("404 as unknown routes for a signed-in talent", async () => {
      const w = await seed();
      const auth = `Bearer ${w.talentToken}`;
      const days = { days: ["2031-03-16"] };

      const list = await request(server())
        .get(`${CALENDAR_ROUTE}?from=2031-03-01&to=2031-03-31`)
        .set("Authorization", auth)
        .expect(404);
      const block = await request(server())
        .put(CALENDAR_ROUTE)
        .set("Authorization", auth)
        .send(days)
        .expect(404);
      const unblock = await request(server())
        .delete(CALENDAR_ROUTE)
        .set("Authorization", auth)
        .send(days)
        .expect(404);

      // HTTP_404 is the router's answer: no controller is mounted there. A
      // still-mounted controller would answer 200 or its own NOT_FOUND.
      for (const res of [list, block, unblock]) {
        expect(res.body.code).toBe("HTTP_404");
      }
    });
  });

  describe("the dropped TalentUnavailableDay table", () => {
    it("no longer exists once the migrations have run", async () => {
      const rows = await prisma.$queryRaw<Array<{ name: string | null }>>`
        SELECT to_regclass('public."TalentUnavailableDay"')::text AS name`;
      expect(rows[0]?.name).toBeNull();
    });

    it("is not read or written anywhere in src, the seed or scripts", () => {
      const offenders = ["src", "prisma/seed", "scripts"]
        .flatMap((dir) => tsFilesUnder(join(REPO_ROOT, dir)))
        .filter((file) => /unavailableDay/i.test(readFileSync(file, "utf8")))
        .map((file) => file.slice(REPO_ROOT.length + 1));
      expect(offenders).toEqual([]);
    });
  });

  describe("the deprecated conflict field", () => {
    it("is null on every discover feed row, overlapping shoots included", async () => {
      const w = await seed();

      const res = await request(server())
        .get("/v1/discover/roles")
        .set("Authorization", `Bearer ${w.talentToken}`)
        .expect(200);

      const items = res.body.items as Array<Record<string, unknown>>;
      expect(items.length).toBeGreaterThanOrEqual(3);
      for (const item of items) {
        expect(item).toHaveProperty("conflict", null);
      }
    });

    it("is null on the role detail read", async () => {
      const w = await seed();
      const feed = await request(server())
        .get("/v1/discover/roles")
        .set("Authorization", `Bearer ${w.talentToken}`)
        .expect(200);
      const overlapping = (
        feed.body.items as Array<{ id: string; project: { id: string } }>
      ).find((item) => item.project.id === w.offerProjectId);
      expect(overlapping).toBeDefined();

      const res = await request(server())
        .get(`/v1/discover/roles/${overlapping!.id}`)
        .set("Authorization", `Bearer ${w.talentToken}`)
        .expect(200);

      expect(res.body).toHaveProperty("conflict", null);
    });

    it("is null on the talent's ISSUED booking detail", async () => {
      const w = await seed();

      const res = await request(server())
        .get(`/v1/bookings/me/${w.offerBookingId}`)
        .set("Authorization", `Bearer ${w.talentToken}`)
        .expect(200);

      expect(res.body.status).toBe("ISSUED");
      expect(res.body).toHaveProperty("conflict", null);
    });

    it("is null on the talent's invitation list", async () => {
      const w = await seed();

      const res = await request(server())
        .get("/v1/invitations/me")
        .set("Authorization", `Bearer ${w.talentToken}`)
        .expect(200);

      expect(res.body.items).toHaveLength(1);
      expect(res.body.items[0].id).toBe(w.invitationId);
      expect(res.body.items[0]).toHaveProperty("conflict", null);
    });

    it("is the no-clash shape on the hub invitation card, which requires it", async () => {
      const w = await seed();

      const res = await request(server())
        .get("/v1/talents/me/hub")
        .set("Authorization", `Bearer ${w.talentToken}`)
        .expect(200);

      expect(res.body.invitations).toHaveLength(1);
      expect(res.body.invitations[0].id).toBe(w.invitationId);
      expect(res.body.invitations[0].conflict).toEqual({
        status: "NONE",
        items: [],
      });
      // The card still parses against the shared contract.
      expect(() => HubView.parse(res.body)).not.toThrow();
    });
  });

  describe("the round-4 TestFlight build's own schemas (frozen at 7afbe1b)", () => {
    it("are a real copy: they accept a clash, and refuse a missing hub conflict", () => {
      const clash = {
        status: "CONFLICT",
        items: [
          {
            kind: "BOOKING",
            bookingId: "b1",
            projectId: "p1",
            projectTitle: "Booked Shoot",
            start: "2031-03-10",
            end: "2031-03-20",
          },
        ],
      };
      expect(OldConflictInfo.safeParse(clash).success).toBe(true);
      expect(
        OldConflictInfo.safeParse({
          ...clash,
          items: [{ ...clash.items[0], start: "2031-02-31" }],
        }).success,
      ).toBe(false);
      expect(OldHubInvitationConflict.safeParse({}).success).toBe(false);
      expect(
        OldHubInvitationConflict.safeParse({ conflict: null }).success,
      ).toBe(false);
      expect(OldNullableConflict.safeParse({}).success).toBe(false);
    });

    it("parse the server's NO_CONFLICT constant", () => {
      expect(OldConflictInfo.parse(NO_CONFLICT)).toEqual({
        status: "NONE",
        items: [],
      });
    });

    it("parse the hub card's conflict and every nullable conflict the server sends", async () => {
      const w = await seed();
      const auth = `Bearer ${w.talentToken}`;
      const get = (path: string) =>
        request(server()).get(path).set("Authorization", auth).expect(200);

      const hub = await get("/v1/talents/me/hub");
      const feed = await get("/v1/discover/roles");
      const feedItems = feed.body.items as Array<{ id: string }>;
      const detail = await get(`/v1/discover/roles/${feedItems[0]!.id}`);
      const booking = await get(`/v1/bookings/me/${w.offerBookingId}`);
      const invitations = await get("/v1/invitations/me");

      expect(hub.body.invitations).toHaveLength(1);
      for (const card of hub.body.invitations as unknown[]) {
        expect(OldHubInvitationConflict.safeParse(card).error).toBeUndefined();
      }
      const nullable: unknown[] = [
        ...feedItems,
        detail.body,
        booking.body,
        ...(invitations.body.items as unknown[]),
      ];
      expect(nullable.length).toBeGreaterThanOrEqual(6);
      for (const view of nullable) {
        expect(OldNullableConflict.safeParse(view).error).toBeUndefined();
      }
    });
  });
});
