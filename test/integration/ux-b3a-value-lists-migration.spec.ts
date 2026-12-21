import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { Prisma, PrismaClient } from "@prisma/client";

import {
  disconnectTestPrisma,
  getTestPrisma,
} from "../helpers/database-test-helper";

// =============================================================================
// UX phase B3a — migrations 20261221120000 (enum values), 20261221121000
// (columns, CHECKs) and 20261221122000 (old values mapped).
// -----------------------------------------------------------------------------
// Global setup deployed all three against an empty schema. This spec seeds
// every old value the way the previous API revision stores it, runs the
// SAME mapping file again (its idempotency contract: it is also how rows
// written during the rollout get mapped), and checks each row. Then it
// checks the new columns' defaults and CHECKs.
// =============================================================================

const MAPPING_SQL = readFileSync(
  join(
    __dirname,
    "../../prisma/migrations/20261221122000_ux_b3a_value_lists_mapping/migration.sql",
  ),
  "utf8",
);

const PHONE_PREFIX = "+2010773310";

/** `YYYY-MM-DD` that many days after `day`. */
function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

const asDate = (day: string) => new Date(`${day}T00:00:00.000Z`);
const dayOf = (date: Date | null) => date?.toISOString().slice(0, 10) ?? null;

describe("integration — value lists migration (UX phase B3a)", () => {
  let prisma: PrismaClient;
  let seq = 0;
  /** The Cairo calendar day, as the migration reads it. */
  let today: string;

  async function cleanup(): Promise<void> {
    await prisma.role.deleteMany({
      where: {
        project: {
          producer: { user: { phone: { startsWith: PHONE_PREFIX } } },
        },
      },
    });
    await prisma.project.deleteMany({
      where: { producer: { user: { phone: { startsWith: PHONE_PREFIX } } } },
    });
    await prisma.user.deleteMany({
      where: { phone: { startsWith: PHONE_PREFIX } },
    });
  }

  async function makeTalent(
    data: Partial<Prisma.TalentProfileUncheckedCreateInput> = {},
  ): Promise<string> {
    seq += 1;
    const user = await prisma.user.create({
      data: {
        phone: `${PHONE_PREFIX}${String(seq).padStart(2, "0")}`,
        role: "TALENT",
      },
    });
    const profile = await prisma.talentProfile.create({
      data: {
        userId: user.id,
        displayName: `Value Lists Talent ${seq}`,
        dob: new Date("1995-06-15T00:00:00.000Z"),
        gender: "FEMALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR"],
        languages: [],
        skills: [],
        dialects: [],
        ...data,
      },
    });
    return profile.id;
  }

  async function makeRole(gender: "MALE" | "FEMALE" | "OTHER" | null) {
    seq += 1;
    const user = await prisma.user.create({
      data: {
        phone: `${PHONE_PREFIX}${String(seq).padStart(2, "0")}`,
        role: "PRODUCER",
      },
    });
    const producer = await prisma.producerProfile.create({
      data: {
        userId: user.id,
        companyName: "Mizan Studios",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
      },
    });
    const project = await prisma.project.create({
      data: {
        producerId: producer.id,
        title: "Value lists",
        type: "FILM",
        description: "A long enough description to satisfy the schema.",
        city: "Cairo",
        governorate: "Cairo",
      },
    });
    const role = await prisma.role.create({
      data: {
        projectId: project.id,
        title: "Lead",
        category: "ACTOR",
        gender,
        payStatus: "UNPAID",
        description: "A role description long enough.",
      },
    });
    return role.id;
  }

  const talent = (id: string) =>
    prisma.talentProfile.findUniqueOrThrow({ where: { id } });

  async function runMapping(): Promise<void> {
    await prisma.$executeRawUnsafe(MAPPING_SQL);
  }

  /** The SQLSTATE a raw statement fails with, or null when it succeeds. */
  async function sqlState(sql: string, ...values: unknown[]) {
    try {
      await prisma.$executeRawUnsafe(sql, ...values);
      return null;
    } catch (err) {
      const meta = (err as { meta?: { code?: string } }).meta;
      return meta?.code ?? String(err);
    }
  }

  beforeAll(async () => {
    prisma = getTestPrisma();
    await cleanup();
    const [row] = await prisma.$queryRawUnsafe<{ today: string }[]>(
      `SELECT ((now() AT TIME ZONE 'Africa/Cairo')::date)::text AS today`,
    );
    today = row.today;
  });

  afterAll(async () => {
    await cleanup();
    await disconnectTestPrisma();
  });

  it("maps a talent's gender OTHER to PREFER_NOT_TO_SAY and keeps the rest", async () => {
    const other = await makeTalent({ gender: "OTHER" });
    const male = await makeTalent({ gender: "MALE" });
    const female = await makeTalent({ gender: "FEMALE" });
    const nonBinary = await makeTalent({ gender: "NON_BINARY" });

    await runMapping();

    expect((await talent(other)).gender).toBe("PREFER_NOT_TO_SAY");
    expect((await talent(male)).gender).toBe("MALE");
    expect((await talent(female)).gender).toBe("FEMALE");
    expect((await talent(nonBinary)).gender).toBe("NON_BINARY");
  });

  it("maps a role's gender OTHER to NON_BINARY and keeps the rest", async () => {
    const other = await makeRole("OTHER");
    const male = await makeRole("MALE");
    const open = await makeRole(null);

    await runMapping();

    const gender = async (id: string) =>
      (await prisma.role.findUniqueOrThrow({ where: { id } })).gender;
    expect(await gender(other)).toBe("NON_BINARY");
    expect(await gender(male)).toBe("MALE");
    expect(await gender(open)).toBeNull();
  });

  it("maps APPLICATIONS_ONLY to HIDDEN and keeps PUBLIC and HIDDEN", async () => {
    const appsOnly = await makeTalent({ visibility: "APPLICATIONS_ONLY" });
    const publicRow = await makeTalent({ visibility: "PUBLIC" });
    const hidden = await makeTalent({ visibility: "HIDDEN" });

    await runMapping();

    expect((await talent(appsOnly)).visibility).toBe("HIDDEN");
    expect((await talent(publicRow)).visibility).toBe("PUBLIC");
    expect((await talent(hidden)).visibility).toBe("HIDDEN");
  });

  it("maps BUSY through a day to come to NOT_AVAILABLE from the next day", async () => {
    const later = await makeTalent({
      availabilityStatus: "BUSY",
      busyUntil: asDate(addDays(today, 10)),
    });
    // The last busy day is today: still busy, open again tomorrow.
    const lastDay = await makeTalent({
      availabilityStatus: "BUSY",
      busyUntil: asDate(today),
    });

    await runMapping();

    const a = await talent(later);
    expect(a.availabilityStatus).toBe("NOT_AVAILABLE");
    expect(dayOf(a.availableFrom)).toBe(addDays(today, 11));
    expect(a.busyUntil).toBeNull();
    const b = await talent(lastDay);
    expect(b.availabilityStatus).toBe("NOT_AVAILABLE");
    expect(dayOf(b.availableFrom)).toBe(addDays(today, 1));
    expect(b.busyUntil).toBeNull();
  });

  it("maps a BUSY whose day has passed to OPEN, as it already read", async () => {
    const past = await makeTalent({
      availabilityStatus: "BUSY",
      busyUntil: asDate(addDays(today, -1)),
    });

    await runMapping();

    expect(await talent(past)).toMatchObject({
      availabilityStatus: "OPEN",
      availableFrom: null,
      busyUntil: null,
    });
  });

  it("maps NOT_LOOKING to NOT_AVAILABLE with no date, and keeps OPEN", async () => {
    const notLooking = await makeTalent({ availabilityStatus: "NOT_LOOKING" });
    const open = await makeTalent({ availabilityStatus: "OPEN" });

    await runMapping();

    expect(await talent(notLooking)).toMatchObject({
      availabilityStatus: "NOT_AVAILABLE",
      availableFrom: null,
      busyUntil: null,
    });
    expect(await talent(open)).toMatchObject({
      availabilityStatus: "OPEN",
      availableFrom: null,
    });
  });

  it("maps INTERNATIONAL to ALL_EGYPT and keeps the rest", async () => {
    const abroad = await makeTalent({
      travelReadiness: "INTERNATIONAL",
      openToTravel: true,
    });
    const home = await makeTalent({
      travelReadiness: "OWN_GOVERNORATE",
      openToTravel: false,
    });
    const egypt = await makeTalent({
      travelReadiness: "ALL_EGYPT",
      openToTravel: true,
    });
    const unset = await makeTalent();

    await runMapping();

    expect(await talent(abroad)).toMatchObject({
      travelReadiness: "ALL_EGYPT",
      openToTravel: true,
      travelGovernorates: [],
    });
    expect((await talent(home)).travelReadiness).toBe("OWN_GOVERNORATE");
    expect((await talent(egypt)).travelReadiness).toBe("ALL_EGYPT");
    expect((await talent(unset)).travelReadiness).toBeNull();
  });

  it("never rewrites a stored skill level, a look value or a new value", async () => {
    const picks = [
      { skill: "سباحة", level: "هوبي" },
      { skill: "سواقة", level: "بتعلم" },
      { skill: "انجليزي", level: "بطلاقة" },
    ];
    const id = await makeTalent({
      skillsDetailed: picks,
      eyeColor: "BLACK",
      hairColor: "DARK_BROWN",
      clothingSize: "M",
      availabilityStatus: "LIMITED",
      availableFrom: asDate(addDays(today, 5)),
      visibility: "VERIFIED_PRODUCERS",
      travelReadiness: "SELECTED_GOVERNORATES",
      travelGovernorates: ["Giza"],
      build: "ATHLETIC",
    });
    const before = await talent(id);

    await runMapping();

    const after = await talent(id);
    expect(after).toEqual({ ...before, updatedAt: after.updatedAt });
    expect(after.skillsDetailed).toEqual(picks);
  });

  it("is idempotent: a second run changes nothing", async () => {
    const id = await makeTalent({
      gender: "OTHER",
      visibility: "APPLICATIONS_ONLY",
      availabilityStatus: "BUSY",
      busyUntil: asDate(addDays(today, 3)),
      travelReadiness: "INTERNATIONAL",
      openToTravel: true,
    });
    await runMapping();
    const once = await talent(id);
    await runMapping();
    const twice = await talent(id);
    expect(twice).toEqual(once);
    expect(once).toMatchObject({
      gender: "PREFER_NOT_TO_SAY",
      visibility: "HIDDEN",
      availabilityStatus: "NOT_AVAILABLE",
      travelReadiness: "ALL_EGYPT",
    });
    expect(dayOf(once.availableFrom)).toBe(addDays(today, 4));
  });

  it("gives an existing row the new columns empty", async () => {
    const id = await makeTalent();
    expect(await talent(id)).toMatchObject({
      availableFrom: null,
      travelGovernorates: [],
      build: null,
    });
    const roleId = await makeRole("FEMALE");
    expect(
      await prisma.role.findUniqueOrThrow({ where: { id: roleId } }),
    ).toMatchObject({
      eyeColor: null,
      hairColor: null,
      build: null,
      clothingSize: null,
      languageLevel: null,
      experienceLevel: null,
      professionalLevel: null,
      licenceLevel: null,
      stuntLevel: null,
      accentLevel: null,
    });
  });

  it("keeps availableFrom with LIMITED or NOT_AVAILABLE only", async () => {
    const id = await makeTalent();
    const set = (status: string, day: string | null) =>
      sqlState(
        `UPDATE "TalentProfile" SET "availabilityStatus" = $1::"AvailabilityStatus", "availableFrom" = $2::date WHERE "id" = $3`,
        status,
        day,
        id,
      );
    const day = addDays(today, 5);
    expect(await set("LIMITED", day)).toBeNull();
    expect(await set("NOT_AVAILABLE", day)).toBeNull();
    expect(await set("NOT_AVAILABLE", null)).toBeNull();
    expect(await set("OPEN", null)).toBeNull();
    // 23514 = check_violation
    expect(await set("OPEN", day)).toBe("23514");
    expect(await set("NOT_LOOKING", day)).toBe("23514");
  });

  it("keeps travelGovernorates non-empty exactly with SELECTED_GOVERNORATES", async () => {
    const id = await makeTalent();
    const set = (readiness: string | null, list: string[]) =>
      sqlState(
        `UPDATE "TalentProfile" SET "travelReadiness" = $1::"TravelReadiness", "travelGovernorates" = $2::text[] WHERE "id" = $3`,
        readiness,
        list,
        id,
      );
    expect(await set("SELECTED_GOVERNORATES", ["Giza", "Luxor"])).toBeNull();
    expect(await set("ALL_EGYPT", [])).toBeNull();
    expect(await set(null, [])).toBeNull();
    expect(await set("SELECTED_GOVERNORATES", [])).toBe("23514");
    expect(await set("ALL_EGYPT", ["Giza"])).toBe("23514");
    expect(await set(null, ["Giza"])).toBe("23514");
  });

  it("keeps every old value in the enums for the previous revision", async () => {
    const values = await prisma.$queryRawUnsafe<
      { type: string; value: string }[]
    >(
      `SELECT t.typname AS type, e.enumlabel AS value
         FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
        WHERE t.typname IN ('Gender', 'ProfileVisibility', 'AvailabilityStatus', 'TravelReadiness', 'HairColor', 'EyeColor', 'SkillLevelScale', 'BodyBuild')`,
    );
    const of = (type: string) =>
      values.filter((v) => v.type === type).map((v) => v.value);
    expect(of("Gender")).toEqual(
      expect.arrayContaining([
        "MALE",
        "FEMALE",
        "OTHER",
        "NON_BINARY",
        "PREFER_NOT_TO_SAY",
      ]),
    );
    expect(of("ProfileVisibility")).toEqual(
      expect.arrayContaining([
        "PUBLIC",
        "APPLICATIONS_ONLY",
        "HIDDEN",
        "VERIFIED_PRODUCERS",
      ]),
    );
    expect(of("AvailabilityStatus")).toEqual(
      expect.arrayContaining([
        "OPEN",
        "BUSY",
        "NOT_LOOKING",
        "LIMITED",
        "NOT_AVAILABLE",
      ]),
    );
    expect(of("TravelReadiness")).toEqual(
      expect.arrayContaining([
        "OWN_GOVERNORATE",
        "ALL_EGYPT",
        "INTERNATIONAL",
        "SELECTED_GOVERNORATES",
      ]),
    );
    expect(of("HairColor")).toEqual(
      expect.arrayContaining(["DARK_BROWN", "BALD"]),
    );
    expect(of("EyeColor")).toEqual(expect.arrayContaining(["BLACK"]));
    expect(of("SkillLevelScale")).toEqual(
      expect.arrayContaining(["STUNT", "ACCENT"]),
    );
    expect(of("BodyBuild")).toEqual(["SLIM", "AVERAGE", "ATHLETIC", "BROAD"]);
  });
});
