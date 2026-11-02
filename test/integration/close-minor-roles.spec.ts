import type { PrismaClient } from "@prisma/client";

import { closeMinorRoles } from "../../src/modules/project/minor-roles-cleanup";
import {
  disconnectTestPrisma,
  getTestPrisma,
} from "../helpers/database-test-helper";

// =============================================================================
// scripts/close-minor-roles.ts (decision 2026-11-02: no minor roles).
// The logic lives in minor-roles-cleanup.ts; this runs it against real rows.
// =============================================================================

const NOW = new Date("2026-11-02T12:00:00.000Z");

describe("integration — close minor roles", () => {
  let prisma: PrismaClient;

  async function cleanup(): Promise<void> {
    await prisma.bookingAttention.deleteMany();
    await prisma.tapeRequest.deleteMany();
    await prisma.booking.deleteMany();
    await prisma.application.deleteMany();
    await prisma.role.deleteMany();
    await prisma.project.deleteMany();
    await prisma.producerProfile.deleteMany();
    await prisma.talentProfile.deleteMany();
    await prisma.user.deleteMany({
      where: { phone: { startsWith: "+2010779001" } },
    });
  }

  let phoneSeq = 0;
  async function talent(dob: string, isMinor = false): Promise<string> {
    phoneSeq += 1;
    const user = await prisma.user.create({
      data: {
        phone: `+2010779001${String(phoneSeq).padStart(2, "0")}`,
        role: "TALENT",
        roleConfirmedAt: NOW,
      },
    });
    const t = await prisma.talentProfile.create({
      data: {
        userId: user.id,
        displayName: `Talent ${phoneSeq}`,
        dob: new Date(dob),
        isMinor,
        gender: "FEMALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR"],
        languages: [],
        skills: [],
        dialects: [],
      },
    });
    return t.id;
  }

  async function world() {
    const pu = await prisma.user.create({
      data: { phone: "+201077900100", role: "PRODUCER", roleConfirmedAt: NOW },
    });
    const producer = await prisma.producerProfile.create({
      data: {
        userId: pu.id,
        companyName: "Mizan",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified: true,
      },
    });
    const project = await prisma.project.create({
      data: {
        producerId: producer.id,
        title: "Cairo Nights",
        type: "FILM",
        description: "A long enough description to satisfy the schema.",
        city: "Cairo",
        governorate: "Cairo",
        status: "PUBLISHED",
      },
    });
    const role = (data: {
      ageMin?: number;
      ageMax?: number;
      ageGroup?: "ADULT" | "KID";
    }) =>
      prisma.role.create({
        data: {
          projectId: project.id,
          title: "Role",
          category: "ACTOR",
          requiredSkills: [],
          dialects: [],
          payStatus: "UNPAID",
          description: "A role description long enough.",
          ...data,
        },
      });
    const kidRange = await role({ ageMin: 10, ageMax: 14 });
    const kidGroup = await role({ ageGroup: "KID" });
    const teenMax = await role({ ageMin: 16, ageMax: 25 });
    const adult = await role({ ageMin: 20, ageMax: 40 });

    const adultTalent = await talent("1995-01-01T00:00:00.000Z");
    const teen = await talent("2010-01-01T00:00:00.000Z");
    const flaggedMinor = await talent("1990-01-01T00:00:00.000Z", true);

    const app = (roleId: string, talentId: string, status = "SUBMITTED") =>
      prisma.application.create({
        data: {
          roleId,
          talentId,
          selectedMediaIds: [],
          status: status as "SUBMITTED",
        },
      });
    const teenOnAdult = await app(adult.id, teen);
    const flaggedOnAdult = await app(adult.id, flaggedMinor, "SHORTLISTED");
    const adultOnAdult = await app(adult.id, adultTalent);
    const adultOnKid = await app(kidRange.id, adultTalent, "SHORTLISTED");
    const adultOnTeen = await app(teenMax.id, adultTalent, "SHORTLISTED");

    const tape = await prisma.tapeRequest.create({
      data: {
        applicationId: teenOnAdult.id,
        talentId: teen,
        producerId: producer.id,
        instructions: "Read the scene",
      },
    });

    const booking = (
      applicationId: string,
      roleId: string,
      talentId: string,
      status: "ISSUED" | "ACCEPTED",
    ) =>
      prisma.booking.create({
        data: {
          applicationId,
          roleId,
          talentId,
          producerId: producer.id,
          status,
          agreedPayStatus: "UNPAID",
        },
      });
    const offerOnKid = await booking(
      adultOnKid.id,
      kidRange.id,
      adultTalent,
      "ISSUED",
    );
    const acceptedOnTeen = await booking(
      adultOnTeen.id,
      teenMax.id,
      adultTalent,
      "ACCEPTED",
    );
    const adultOffer = await booking(
      adultOnAdult.id,
      adult.id,
      adultTalent,
      "ISSUED",
    );

    return {
      roles: { kidRange, kidGroup, teenMax, adult },
      apps: { teenOnAdult, flaggedOnAdult, adultOnAdult },
      tape,
      offerOnKid,
      acceptedOnTeen,
      adultOffer,
    };
  }

  beforeAll(() => {
    prisma = getTestPrisma();
  });

  beforeEach(cleanup);

  afterAll(async () => {
    await cleanup();
    await disconnectTestPrisma();
  });

  it("dry run reports the scope and changes nothing", async () => {
    const w = await world();
    const report = await closeMinorRoles(prisma, { now: NOW, dryRun: true });

    expect(new Set(report.rolesClosed)).toEqual(
      new Set([w.roles.kidRange.id, w.roles.kidGroup.id, w.roles.teenMax.id]),
    );
    expect(new Set(report.applicationsWithdrawn)).toEqual(
      new Set([w.apps.teenOnAdult.id, w.apps.flaggedOnAdult.id]),
    );
    expect(report.offersCancelled).toEqual([w.offerOnKid.id]);
    expect(report.bookingsFlagged).toEqual([w.acceptedOnTeen.id]);

    const open = await prisma.role.count({ where: { closedAt: null } });
    expect(open).toBe(4);
    expect(await prisma.bookingAttention.count()).toBe(0);
  });

  it("closes, withdraws, cancels and flags; a second run does nothing", async () => {
    const w = await world();
    await closeMinorRoles(prisma, { now: NOW, dryRun: false });

    const roles = await prisma.role.findMany();
    const closed = roles.filter((r) => r.closedAt !== null).map((r) => r.id);
    expect(new Set(closed)).toEqual(
      new Set([w.roles.kidRange.id, w.roles.kidGroup.id, w.roles.teenMax.id]),
    );

    const apps = await prisma.application.findMany();
    const byId = new Map(apps.map((a) => [a.id, a.status]));
    expect(byId.get(w.apps.teenOnAdult.id)).toBe("WITHDRAWN");
    expect(byId.get(w.apps.flaggedOnAdult.id)).toBe("WITHDRAWN");
    expect(byId.get(w.apps.adultOnAdult.id)).toBe("SUBMITTED");

    expect(
      (await prisma.tapeRequest.findUniqueOrThrow({ where: { id: w.tape.id } }))
        .status,
    ).toBe("CANCELLED");

    const bookings = new Map(
      (await prisma.booking.findMany()).map((b) => [b.id, b.status]),
    );
    expect(bookings.get(w.offerOnKid.id)).toBe("CANCELLED");
    expect(bookings.get(w.acceptedOnTeen.id)).toBe("ACCEPTED");
    expect(bookings.get(w.adultOffer.id)).toBe("ISSUED");

    const flags = await prisma.bookingAttention.findMany();
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({
      bookingId: w.acceptedOnTeen.id,
      reason: "MINOR_ROLE",
    });

    const again = await closeMinorRoles(prisma, { now: NOW, dryRun: false });
    expect(again).toMatchObject({
      rolesClosed: [],
      applicationsWithdrawn: [],
      offersCancelled: [],
      bookingsFlagged: [],
    });
    expect(await prisma.bookingAttention.count()).toBe(1);
  });
});
