import {
  AddRoleInput,
  CreateProjectInput,
  SHOOT_DAYS_MAX,
  UpdateProjectInput,
  UpdateRoleInput,
  deriveShootWindow,
  isShootDay,
} from "./project";

// =============================================================================
// Production round 1 — shoot mode/days, the map pin, and the role write
// restrictions (gender MALE/FEMALE required, pay PAID/UNPAID).
// =============================================================================

const DAY_MS = 24 * 60 * 60 * 1000;
const day = (offsetDays: number): string =>
  new Date(Date.now() + offsetDays * DAY_MS).toISOString().slice(0, 10);

const BASE = {
  title: "Short film",
  type: "SHORT_FILM",
  description: "A long enough description for the schema to accept it.",
  city: "Cairo",
  governorate: "Cairo",
} as const;

describe("isShootDay", () => {
  it("accepts real calendar days only", () => {
    expect(isShootDay("2027-02-28")).toBe(true);
    expect(isShootDay("2027-02-30")).toBe(false);
    expect(isShootDay("2027-2-3")).toBe(false);
    expect(isShootDay("2027-02-28T00:00:00.000Z")).toBe(false);
  });
});

describe("deriveShootWindow", () => {
  it("sorts the days and derives shootStart/shootEnd as first/last", () => {
    const out = deriveShootWindow({
      shootMode: "DAYS" as const,
      shootDays: ["2027-05-10", "2027-05-02"],
      shootStart: "2020-01-01T00:00:00.000Z" as string | null,
      shootEnd: null as string | null,
    });
    expect(out.shootDays).toEqual(["2027-05-02", "2027-05-10"]);
    expect(out.shootStart).toBe("2027-05-02T00:00:00.000Z");
    expect(out.shootEnd).toBe("2027-05-10T00:00:00.000Z");
  });

  it("leaves RANGE (and mode-less) bodies untouched", () => {
    const body = { shootStart: "2027-05-02T00:00:00.000Z" };
    expect(deriveShootWindow(body)).toBe(body);
  });
});

describe("CreateProjectInput — shoot mode", () => {
  it("defaults to RANGE when shootMode is omitted (no days required)", () => {
    expect(CreateProjectInput.safeParse(BASE).success).toBe(true);
  });

  it("DAYS derives the window — the client may omit shootStart/shootEnd", () => {
    const parsed = CreateProjectInput.parse({
      ...BASE,
      shootMode: "DAYS",
      shootDays: [day(20), day(10)],
    });
    expect(parsed.shootDays).toEqual([day(10), day(20)]);
    expect(parsed.shootStart).toBe(`${day(10)}T00:00:00.000Z`);
    expect(parsed.shootEnd).toBe(`${day(20)}T00:00:00.000Z`);
  });

  it("derives the window the service checks the deadline against (round 4, G)", () => {
    // Deadline-after-first-day is PROJECT_APPLY_DEADLINE_AFTER_SHOOT, raised
    // by the service by Cairo day; the schema hands it the derived start.
    const parsed = CreateProjectInput.parse({
      ...BASE,
      shootMode: "DAYS",
      shootDays: [day(10), day(20)],
      applyDeadline: `${day(15)}T00:00:00.000Z`,
    });
    expect(parsed.shootStart).toBe(`${day(10)}T00:00:00.000Z`);
    expect(parsed.applyDeadline).toBe(`${day(15)}T00:00:00.000Z`);
  });

  it("refuses a past day via the derived shootStart", () => {
    const r = CreateProjectInput.safeParse({
      ...BASE,
      shootMode: "DAYS",
      shootDays: [day(-5), day(10)],
    });
    expect(r.success).toBe(false);
  });

  it("requires a non-empty list in DAYS mode", () => {
    expect(
      CreateProjectInput.safeParse({
        ...BASE,
        shootMode: "DAYS",
        shootDays: [],
      }).success,
    ).toBe(false);
    expect(
      CreateProjectInput.safeParse({ ...BASE, shootMode: "DAYS" }).success,
    ).toBe(false);
  });

  it("refuses days in RANGE mode, and days without a mode", () => {
    expect(
      CreateProjectInput.safeParse({
        ...BASE,
        shootMode: "RANGE",
        shootDays: [day(10)],
      }).success,
    ).toBe(false);
    expect(
      CreateProjectInput.safeParse({ ...BASE, shootDays: [day(10)] }).success,
    ).toBe(false);
  });

  it("refuses duplicates, malformed days and more than the cap", () => {
    const dup = CreateProjectInput.safeParse({
      ...BASE,
      shootMode: "DAYS",
      shootDays: [day(10), day(10)],
    });
    expect(dup.success).toBe(false);
    const bad = CreateProjectInput.safeParse({
      ...BASE,
      shootMode: "DAYS",
      shootDays: ["10/05/2027"],
    });
    expect(bad.success).toBe(false);
    const many = Array.from({ length: SHOOT_DAYS_MAX + 1 }, (_, i) =>
      day(10 + i),
    );
    expect(
      CreateProjectInput.safeParse({
        ...BASE,
        shootMode: "DAYS",
        shootDays: many,
      }).success,
    ).toBe(false);
  });
});

describe("lat/lng", () => {
  it("accepts a pin in range, both together", () => {
    expect(
      CreateProjectInput.safeParse({ ...BASE, lat: 30.0444, lng: 31.2357 })
        .success,
    ).toBe(true);
  });

  it("refuses one without the other", () => {
    expect(CreateProjectInput.safeParse({ ...BASE, lat: 30 }).success).toBe(
      false,
    );
    expect(UpdateProjectInput.safeParse({ lat: null }).success).toBe(false);
  });

  it("refuses out-of-range coordinates", () => {
    expect(
      CreateProjectInput.safeParse({ ...BASE, lat: 91, lng: 31 }).success,
    ).toBe(false);
    expect(
      CreateProjectInput.safeParse({ ...BASE, lat: 30, lng: -181 }).success,
    ).toBe(false);
  });

  it("clears with both null on update", () => {
    expect(UpdateProjectInput.safeParse({ lat: null, lng: null }).success).toBe(
      true,
    );
  });
});

describe("UpdateProjectInput — shoot mode", () => {
  it("switching to RANGE with dates is fine", () => {
    expect(
      UpdateProjectInput.safeParse({
        shootMode: "RANGE",
        shootStart: `${day(10)}T00:00:00.000Z`,
        shootEnd: `${day(12)}T00:00:00.000Z`,
      }).success,
    ).toBe(true);
  });

  it("DAYS derives the window in a patch too", () => {
    const parsed = UpdateProjectInput.parse({
      shootMode: "DAYS",
      shootDays: [day(30), day(11)],
    });
    expect(parsed.shootStart).toBe(`${day(11)}T00:00:00.000Z`);
    expect(parsed.shootEnd).toBe(`${day(30)}T00:00:00.000Z`);
  });
});

const ROLE = {
  title: "Lead",
  category: "ACTOR",
  description: "A long enough role description.",
  payStatus: "PAID",
  gender: "FEMALE",
} as const;

describe("AddRoleInput — production round 1", () => {
  it("requires gender, MALE or FEMALE", () => {
    const { gender: _gender, ...noGender } = ROLE;
    expect(AddRoleInput.safeParse(noGender).success).toBe(false);
    expect(AddRoleInput.safeParse({ ...ROLE, gender: "OTHER" }).success).toBe(
      false,
    );
    expect(AddRoleInput.safeParse(ROLE).success).toBe(true);
  });

  it("writes PAID or UNPAID only, amount optional when PAID", () => {
    expect(
      AddRoleInput.safeParse({ ...ROLE, payStatus: "UNPAID" }).success,
    ).toBe(true);
    expect(
      AddRoleInput.safeParse({ ...ROLE, payStatus: "DEFERRED" }).success,
    ).toBe(false);
    expect(
      AddRoleInput.safeParse({ ...ROLE, payStatus: "BARTER" }).success,
    ).toBe(false);
  });
});

describe("UpdateRoleInput — production round 1", () => {
  it("gender is optional but never null or OTHER", () => {
    expect(UpdateRoleInput.safeParse({}).success).toBe(true);
    expect(UpdateRoleInput.safeParse({ gender: "MALE" }).success).toBe(true);
    expect(UpdateRoleInput.safeParse({ gender: null }).success).toBe(false);
    expect(UpdateRoleInput.safeParse({ gender: "OTHER" }).success).toBe(false);
  });

  it("refuses legacy pay statuses", () => {
    expect(UpdateRoleInput.safeParse({ payStatus: "BARTER" }).success).toBe(
      false,
    );
    expect(UpdateRoleInput.safeParse({ payStatus: "UNPAID" }).success).toBe(
      true,
    );
  });
});
