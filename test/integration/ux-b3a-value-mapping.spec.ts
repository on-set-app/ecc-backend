import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { Prisma, PrismaClient } from "@prisma/client";

import {
  disconnectTestPrisma,
  getTestPrisma,
} from "../helpers/database-test-helper";

// =============================================================================
// UX phase B3a — the stored-value mapping (migration 20261221122000) and its
// undo (scripts/ux-b3a-value-mapping-undo.sql).
// -----------------------------------------------------------------------------
// Global setup deployed every migration against an empty schema. This spec
// seeds every old value the way a shipped build stores it, runs the SAME
// mapping file again (its idempotency contract: it is also how rows written
// later with old values get mapped), and checks each row, the backup rows,
// a second run, and the undo.
// =============================================================================

const ROOT = join(__dirname, "../..");
const MAPPING_SQL = readFileSync(
  join(
    ROOT,
    "prisma/migrations/20261221122000_ux_b3a_value_lists_mapping/migration.sql",
  ),
  "utf8",
);
const UNDO_SQL = readFileSync(
  join(ROOT, "scripts/ux-b3a-value-mapping-undo.sql"),
  "utf8",
);

/**
 * A file's statements, one per call (a prepared statement holds one): the
 * plain statements before the DO block, then the DO block whole.
 */
function statementsOf(sql: string): string[] {
  const start = sql.search(/^DO \$/m);
  const head = sql
    .slice(0, start)
    .split("\n")
    .filter((line) => !line.startsWith("--"))
    .join("\n");
  return [
    ...head
      .split(/;\s*\n/)
      .map((s) => s.trim())
      .filter(Boolean),
    sql.slice(start).trim(),
  ];
}

const PHONE_PREFIX = "+2010773312";

/** `YYYY-MM-DD` that many days after `day`. */
function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

const asDate = (day: string) => new Date(`${day}T00:00:00.000Z`);
const dayOf = (date: Date | null) => date?.toISOString().slice(0, 10) ?? null;

type TalentData = Partial<Prisma.TalentProfileUncheckedCreateInput>;

describe("integration — value mapping migration (UX phase B3a)", () => {
  let prisma: PrismaClient;
  let seq = 0;
  /** The Cairo calendar day, as the migration reads it. */
  let today: string;

  async function run(sql: string): Promise<void> {
    for (const statement of statementsOf(sql)) {
      await prisma.$executeRawUnsafe(statement);
    }
  }
  const runMapping = () => run(MAPPING_SQL);
  const runUndo = () => run(UNDO_SQL);

  /** Every user (and what hangs off them) and every backup row: the mapping runs over whole tables. */
  async function cleanup(): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        await prisma.$executeRawUnsafe('TRUNCATE TABLE "User" CASCADE');
        break;
      } catch (err) {
        const deadlock = String(err).includes("40P01");
        if (!deadlock || attempt >= 5) throw err;
        await new Promise((r) => setTimeout(r, 100 * attempt));
      }
    }
    await prisma.valueMappingBackup.deleteMany({
      where: { mapping: "ux_b3a" },
    });
  }

  async function makeUser(role: "TALENT" | "PRODUCER"): Promise<string> {
    seq += 1;
    const user = await prisma.user.create({
      data: {
        phone: `${PHONE_PREFIX}${String(seq).padStart(3, "0")}`,
        role,
      },
    });
    return user.id;
  }

  async function makeTalent(data: TalentData = {}): Promise<string> {
    const profile = await prisma.talentProfile.create({
      data: {
        userId: await makeUser("TALENT"),
        displayName: `Value Mapping Talent ${seq}`,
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
    const producer = await prisma.producerProfile.create({
      data: {
        userId: await makeUser("PRODUCER"),
        companyName: "Nile Studio",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
      },
    });
    const project = await prisma.project.create({
      data: {
        producerId: producer.id,
        title: "Value mapping",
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

  async function makeSavedSearch(filters: Prisma.InputJsonValue) {
    const search = await prisma.savedSearch.create({
      data: { talentId: await makeTalent(), name: "Mine", filters },
    });
    return search.id;
  }

  const talent = (id: string) =>
    prisma.talentProfile.findUniqueOrThrow({ where: { id } });
  const roleGender = async (id: string) =>
    (await prisma.role.findUniqueOrThrow({ where: { id } })).gender;
  const searchFilters = async (id: string) =>
    (await prisma.savedSearch.findUniqueOrThrow({ where: { id } })).filters;

  /** Every old value a shipped build stores, and rows that must not move. */
  async function seed() {
    const t = {
      other: await makeTalent({ gender: "OTHER" }),
      male: await makeTalent({ gender: "MALE" }),
      nonBinary: await makeTalent({ gender: "NON_BINARY" }),
      appsOnly: await makeTalent({ visibility: "APPLICATIONS_ONLY" }),
      hidden: await makeTalent({ visibility: "HIDDEN" }),
      busyLater: await makeTalent({
        availabilityStatus: "BUSY",
        busyUntil: asDate(addDays(today, 10)),
      }),
      // The last busy day is today: still busy, open again tomorrow.
      busyToday: await makeTalent({
        availabilityStatus: "BUSY",
        busyUntil: asDate(today),
      }),
      busyPast: await makeTalent({
        availabilityStatus: "BUSY",
        busyUntil: asDate(addDays(today, -1)),
      }),
      notLooking: await makeTalent({ availabilityStatus: "NOT_LOOKING" }),
      limited: await makeTalent({
        availabilityStatus: "LIMITED",
        availableFrom: asDate(addDays(today, 5)),
      }),
      abroad: await makeTalent({
        travelReadiness: "INTERNATIONAL",
        openToTravel: true,
      }),
      home: await makeTalent({
        travelReadiness: "OWN_GOVERNORATE",
        openToTravel: false,
      }),
      selected: await makeTalent({
        travelReadiness: "SELECTED_GOVERNORATES",
        travelGovernorates: ["Giza"],
        openToTravel: true,
      }),
    };
    const roles = {
      other: await makeRole("OTHER"),
      male: await makeRole("MALE"),
      open: await makeRole(null),
    };
    const searches = {
      other: await makeSavedSearch({ gender: "OTHER", category: "ACTOR" }),
      female: await makeSavedSearch({ gender: "FEMALE" }),
      none: await makeSavedSearch({ category: "MODEL" }),
    };
    return { t, roles, searches };
  }

  const backupRows = () =>
    prisma.valueMappingBackup.findMany({
      where: { mapping: "ux_b3a" },
      orderBy: [{ tableName: "asc" }, { rowId: "asc" }, { column: "asc" }],
    });

  beforeAll(async () => {
    prisma = getTestPrisma();
    const [row] = await prisma.$queryRawUnsafe<{ today: string }[]>(
      `SELECT ((now() AT TIME ZONE 'Africa/Cairo')::date)::text AS today`,
    );
    today = row.today;
  });

  beforeEach(cleanup);

  afterAll(async () => {
    await cleanup();
    await disconnectTestPrisma();
  });

  it("maps every old value as the mapping table says, and moves nothing else", async () => {
    const { t, roles, searches } = await seed();

    await runMapping();

    expect((await talent(t.other)).gender).toBe("PREFER_NOT_TO_SAY");
    expect((await talent(t.male)).gender).toBe("MALE");
    expect((await talent(t.nonBinary)).gender).toBe("NON_BINARY");
    expect(await roleGender(roles.other)).toBe("NON_BINARY");
    expect(await roleGender(roles.male)).toBe("MALE");
    expect(await roleGender(roles.open)).toBeNull();
    expect(await searchFilters(searches.other)).toEqual({
      gender: "NON_BINARY",
      category: "ACTOR",
    });
    expect(await searchFilters(searches.female)).toEqual({ gender: "FEMALE" });
    expect(await searchFilters(searches.none)).toEqual({ category: "MODEL" });

    expect((await talent(t.appsOnly)).visibility).toBe("HIDDEN");
    expect((await talent(t.hidden)).visibility).toBe("HIDDEN");
    expect((await talent(t.male)).visibility).toBe("PUBLIC");

    const later = await talent(t.busyLater);
    expect(later.availabilityStatus).toBe("NOT_AVAILABLE");
    expect(dayOf(later.availableFrom)).toBe(addDays(today, 11));
    expect(later.busyUntil).toBeNull();
    const lastDay = await talent(t.busyToday);
    expect(lastDay.availabilityStatus).toBe("NOT_AVAILABLE");
    expect(dayOf(lastDay.availableFrom)).toBe(addDays(today, 1));
    expect(await talent(t.busyPast)).toMatchObject({
      availabilityStatus: "OPEN",
      availableFrom: null,
      busyUntil: null,
    });
    expect(await talent(t.notLooking)).toMatchObject({
      availabilityStatus: "NOT_AVAILABLE",
      availableFrom: null,
      busyUntil: null,
    });
    const limited = await talent(t.limited);
    expect(limited.availabilityStatus).toBe("LIMITED");
    expect(dayOf(limited.availableFrom)).toBe(addDays(today, 5));

    expect(await talent(t.abroad)).toMatchObject({
      travelReadiness: "ALL_EGYPT",
      openToTravel: true,
      travelGovernorates: [],
    });
    expect((await talent(t.home)).travelReadiness).toBe("OWN_GOVERNORATE");
    expect(await talent(t.selected)).toMatchObject({
      travelReadiness: "SELECTED_GOVERNORATES",
      travelGovernorates: ["Giza"],
    });
  });

  it("copies every column value it changes to the backup first, and only those", async () => {
    const { t, roles, searches } = await seed();

    await runMapping();

    const rows = (await backupRows()).map((r) => ({
      table: r.tableName,
      rowId: r.rowId,
      column: r.column,
      old: r.oldValue,
      new: r.newValue,
    }));
    const talentRow = (
      rowId: string,
      column: string,
      old: string | null,
      value: string | null,
    ) => ({ table: "TalentProfile", rowId, column, old, new: value });
    const availability = (
      rowId: string,
      status: [string, string],
      busy: [string | null, string | null],
      from: [string | null, string | null],
    ) => [
      talentRow(rowId, "availabilityStatus", ...status),
      talentRow(rowId, "availableFrom", ...from),
      talentRow(rowId, "busyUntil", ...busy),
    ];
    const expected = [
      {
        table: "Role",
        rowId: roles.other,
        column: "gender",
        old: "OTHER",
        new: "NON_BINARY",
      },
      {
        table: "SavedSearch",
        rowId: searches.other,
        column: "filters.gender",
        old: "OTHER",
        new: "NON_BINARY",
      },
      talentRow(t.other, "gender", "OTHER", "PREFER_NOT_TO_SAY"),
      talentRow(t.appsOnly, "visibility", "APPLICATIONS_ONLY", "HIDDEN"),
      ...availability(
        t.busyLater,
        ["BUSY", "NOT_AVAILABLE"],
        [addDays(today, 10), null],
        [null, addDays(today, 11)],
      ),
      ...availability(
        t.busyToday,
        ["BUSY", "NOT_AVAILABLE"],
        [today, null],
        [null, addDays(today, 1)],
      ),
      ...availability(
        t.busyPast,
        ["BUSY", "OPEN"],
        [addDays(today, -1), null],
        [null, null],
      ),
      ...availability(
        t.notLooking,
        ["NOT_LOOKING", "NOT_AVAILABLE"],
        [null, null],
        [null, null],
      ),
      talentRow(t.abroad, "travelReadiness", "INTERNATIONAL", "ALL_EGYPT"),
    ];
    const order = (r: { table: string; rowId: string; column: string }) =>
      `${r.table}|${r.rowId}|${r.column}`;
    expect(rows.map(order).sort()).toEqual(expected.map(order).sort());
    for (const row of expected) {
      expect(rows).toContainEqual(row);
    }
  });

  it("is idempotent: a second run copies nothing and changes nothing", async () => {
    const { t } = await seed();
    await runMapping();
    const first = await backupRows();
    const before = await prisma.talentProfile.findMany({
      where: { id: { in: Object.values(t) } },
      orderBy: { id: "asc" },
    });

    await runMapping();

    expect(await backupRows()).toEqual(first);
    expect(
      await prisma.talentProfile.findMany({
        where: { id: { in: Object.values(t) } },
        orderBy: { id: "asc" },
      }),
    ).toEqual(before);
  });

  it("undo puts every old value back, keeps a value changed since, and the mapping runs again", async () => {
    const { t, roles, searches } = await seed();
    const snapshot = async () => ({
      talents: await prisma.talentProfile.findMany({
        where: { id: { in: Object.values(t) } },
        orderBy: { id: "asc" },
        select: {
          id: true,
          gender: true,
          visibility: true,
          availabilityStatus: true,
          busyUntil: true,
          availableFrom: true,
          travelReadiness: true,
        },
      }),
      roles: await prisma.role.findMany({
        where: { id: { in: Object.values(roles) } },
        orderBy: { id: "asc" },
        select: { id: true, gender: true },
      }),
      searches: await prisma.savedSearch.findMany({
        where: { id: { in: Object.values(searches) } },
        orderBy: { id: "asc" },
        select: { id: true, filters: true },
      }),
    });
    const original = await snapshot();

    await runMapping();
    // Since the mapping, this talent picked a new gender: the undo keeps it.
    await prisma.talentProfile.update({
      where: { id: t.other },
      data: { gender: "NON_BINARY" },
    });

    await runUndo();

    const restored = await snapshot();
    expect(restored.roles).toEqual(original.roles);
    expect(restored.searches).toEqual(original.searches);
    expect(restored.talents).toEqual(
      original.talents.map((row) =>
        row.id === t.other ? { ...row, gender: "NON_BINARY" } : row,
      ),
    );
    // Only the kept change's backup row is left.
    expect(
      (await backupRows()).map((r) => [r.rowId, r.column, r.oldValue]),
    ).toEqual([[t.other, "gender", "OTHER"]]);

    // A second undo changes nothing; the mapping maps everything again.
    await runUndo();
    expect(await snapshot()).toEqual(restored);
    await runMapping();
    expect((await talent(t.appsOnly)).visibility).toBe("HIDDEN");
    expect(await roleGender(roles.other)).toBe("NON_BINARY");
    expect((await talent(t.notLooking)).availabilityStatus).toBe(
      "NOT_AVAILABLE",
    );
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
      build: "ATHLETIC",
      visibility: "VERIFIED_PRODUCERS",
      gender: "PREFER_NOT_TO_SAY",
    });
    const before = await talent(id);

    await runMapping();

    expect(await talent(id)).toEqual(before);
    expect(await backupRows()).toEqual([]);
  });

  it("keeps both B3a CHECKs and the B1 busyUntil CHECK validated", async () => {
    await seed();
    await runMapping();
    const checks = await prisma.$queryRaw<
      { conname: string; convalidated: boolean }[]
    >`SELECT conname, convalidated FROM pg_constraint
      WHERE conname IN ('TalentProfile_available_from_with_status',
                        'TalentProfile_travel_governorates_with_selected',
                        'TalentProfile_busy_until_with_busy')
      ORDER BY conname`;
    expect(checks.map((c) => [c.conname, c.convalidated])).toEqual([
      ["TalentProfile_available_from_with_status", true],
      ["TalentProfile_busy_until_with_busy", true],
      ["TalentProfile_travel_governorates_with_selected", true],
    ]);
  });
});
