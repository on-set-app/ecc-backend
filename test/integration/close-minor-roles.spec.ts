import { spawnSync } from "node:child_process";
import { join } from "node:path";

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
  async function talent(
    dob: string,
    isMinor = false,
    guardianSetupAt: Date | null = null,
  ): Promise<string> {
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
        guardianSetupAt,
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
      producerId: producer.id,
      roles: { kidRange, kidGroup, teenMax, adult },
      apps: { teenOnAdult, flaggedOnAdult, adultOnAdult },
      offerOnKid,
      acceptedOnTeen,
      adultOffer,
      app,
      booking,
      role,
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

  // UX phase B7: the GUARDIAN_MINORS switch.
  describe("UX phase B7: guardian minors switch", () => {
    async function guardianWorld() {
      const w = await world();
      const child = await talent("2016-01-01T00:00:00.000Z", true, NOW);
      const childOnKid = await w.app(w.roles.kidGroup.id, child, "SHORTLISTED");
      const childOnAdult = await w.app(w.roles.adult.id, child);
      // A second application on the same KID role, by a legacy minor.
      const legacy = await talent("2012-01-01T00:00:00.000Z", true);
      const legacyOnKid = await w.app(w.roles.kidGroup.id, legacy);
      const childOffer = await w.booking(
        childOnKid.id,
        w.roles.kidGroup.id,
        child,
        "ISSUED",
      );
      return {
        ...w,
        child,
        childOnKid,
        childOnAdult,
        legacyOnKid,
        childOffer,
      };
    }

    it("off: KID roles and a guardian-managed child's activity wind down as before", async () => {
      const w = await guardianWorld();
      const report = await closeMinorRoles(prisma, {
        now: NOW,
        dryRun: true,
        guardianMinors: false,
      });
      expect(report.rolesClosed).toContain(w.roles.kidGroup.id);
      expect(new Set(report.applicationsWithdrawn)).toEqual(
        new Set([
          w.apps.teenOnAdult.id,
          w.apps.flaggedOnAdult.id,
          w.childOnKid.id,
          w.childOnAdult.id,
          w.legacyOnKid.id,
        ]),
      );
      expect(report.offersCancelled).toContain(w.childOffer.id);
    });

    // B7 review: kidGroup (ageGroup KID, no ages) is a legacy KID role; a
    // KID role's ages meet the KID rule (kidValid, 8-12).
    it("on: a KID role and a guardian-managed child's activity on it stay; a legacy KID role and the rest wind down", async () => {
      const w = await guardianWorld();
      const kidValid = await w.role({ ageGroup: "KID", ageMin: 8, ageMax: 12 });
      const childOnValid = await w.app(kidValid.id, w.child, "SHORTLISTED");
      const validOffer = await w.booking(
        childOnValid.id,
        kidValid.id,
        w.child,
        "ISSUED",
      );
      const report = await closeMinorRoles(prisma, {
        now: NOW,
        dryRun: false,
        guardianMinors: true,
      });

      expect(new Set(report.rolesClosed)).toEqual(
        new Set([w.roles.kidRange.id, w.roles.kidGroup.id, w.roles.teenMax.id]),
      );
      expect(new Set(report.applicationsWithdrawn)).toEqual(
        new Set([
          w.apps.teenOnAdult.id,
          w.apps.flaggedOnAdult.id,
          w.childOnAdult.id,
          w.childOnKid.id,
          w.legacyOnKid.id,
        ]),
      );
      expect(new Set(report.offersCancelled)).toEqual(
        new Set([w.offerOnKid.id, w.childOffer.id]),
      );
      expect(report.bookingsFlagged).toEqual([w.acceptedOnTeen.id]);

      const kidRole = await prisma.role.findUniqueOrThrow({
        where: { id: kidValid.id },
      });
      expect(kidRole.closedAt).toBeNull();
      const kept = await prisma.application.findUniqueOrThrow({
        where: { id: childOnValid.id },
      });
      expect(kept.status).toBe("SHORTLISTED");
      const offer = await prisma.booking.findUniqueOrThrow({
        where: { id: validOffer.id },
      });
      expect(offer.status).toBe("ISSUED");
    });
  });
  // B7 review: the script itself. GUARDIAN_MINORS must be set to "on" or
  // "off"; unset or empty exits non-zero before the database is touched.
  describe("scripts/close-minor-roles.ts and GUARDIAN_MINORS", () => {
    const ROOT = join(__dirname, "../..");
    // A database nothing listens on: reaching it fails the run with exit 1.
    const NOWHERE = "postgresql://nobody:nobody@127.0.0.1:1/nowhere";

    function run(switchValue: string | undefined, databaseUrl: string) {
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        DATABASE_URL: databaseUrl,
      };
      delete env.GUARDIAN_MINORS;
      if (switchValue !== undefined) env.GUARDIAN_MINORS = switchValue;
      const result = spawnSync(
        join(ROOT, "node_modules/.bin/tsx"),
        ["scripts/close-minor-roles.ts", "--dry-run"],
        { cwd: ROOT, env, encoding: "utf8", timeout: 50_000 },
      );
      return { status: result.status, out: result.stdout + result.stderr };
    }

    it.each([
      ["unset", undefined],
      ["empty", ""],
    ])(
      "%s: exits 2 with the message, before any database access",
      (_label, value) => {
        const { status, out } = run(value, NOWHERE);
        expect(status).toBe(2);
        expect(out).toContain(
          '[close-minor-roles] GUARDIAN_MINORS is not set. Set it to "on" or "off"',
        );
        expect(out).not.toContain("failed");
      },
    );

    it("an unknown value exits 2 the same way", () => {
      const { status, out } = run("yes", NOWHERE);
      expect(status).toBe(2);
      expect(out).toContain('GUARDIAN_MINORS must be "on" or "off"');
    });

    it("set: it goes on to the database (exit 1 where there is none)", () => {
      const { status, out } = run("off", NOWHERE);
      expect(status).toBe(1);
      expect(out).toContain("[close-minor-roles] failed:");
    });

    it.each(["on", "off"])(
      "%s: a dry run reports and writes nothing",
      async (value) => {
        const w = await world();
        const { status, out } = run(value, process.env.DATABASE_URL!);
        expect(status).toBe(0);
        expect(out).toContain("DRY RUN");
        expect(out).toContain(`GUARDIAN_MINORS ${value}`);
        expect(out).toContain("would close roles: 3");
        expect(await prisma.role.count({ where: { closedAt: null } })).toBe(
          Object.keys(w.roles).length,
        );
      },
    );
  });
});
