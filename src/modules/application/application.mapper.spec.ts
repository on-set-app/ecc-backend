import type { MediaAsset, Project, Role, TalentProfile } from "@prisma/client";

import { ApplicationTalentPreview } from "@shared";

import {
  applicantAge,
  toApplicationView,
  toTalentPreview,
  type ApplicationWithEmbeds,
} from "./application.mapper";

// =============================================================================
// The applicant's age on the producer's list and detail: the exact age for an
// adult who shows it, null for a talent who hides it and for a minor (by the
// flag or by a date of birth under 18).
// =============================================================================

const NOW = new Date("2026-12-21T12:00:00.000Z");

type TalentRow = TalentProfile & { mediaAssets: MediaAsset[] };

function talent(overrides: Partial<TalentProfile> = {}): TalentRow {
  return {
    id: "t1",
    userId: "u-talent",
    displayName: "Salma N",
    dob: new Date("1995-06-15T00:00:00.000Z"),
    gender: "FEMALE",
    city: "Cairo",
    governorate: "Cairo",
    categories: ["ACTOR"],
    skills: ["Horse riding"],
    hideAge: false,
    isMinor: false,
    guardianConsentStatus: null,
    idVerifiedAt: null,
    mediaAssets: [],
    ...overrides,
  } as unknown as TalentRow;
}

function application(t: TalentRow): ApplicationWithEmbeds {
  return {
    id: "a1",
    roleId: "r1",
    talentId: t.id,
    note: null,
    selectedMediaIds: [],
    status: "SUBMITTED",
    requiredSkillHits: 0,
    preferredSkillHits: 0,
    producerSeenAt: null,
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    updatedAt: new Date("2026-12-01T00:00:00.000Z"),
    role: {
      id: "r1",
      projectId: "pr1",
      title: "Lead",
      category: "ACTOR",
      requiredSkills: [],
      preferredSkills: [],
      project: {
        id: "pr1",
        title: "Cairo Nights",
        shootStart: null,
        shootEnd: null,
        shootMode: "RANGE",
        shootDays: [],
        applyDeadline: null,
      } as unknown as Project,
    } as unknown as Role & { project: Project },
    talent: t,
  } as unknown as ApplicationWithEmbeds;
}

/** A date of birth `years` years before NOW, shifted by `days`. */
function dobYearsAgo(years: number, days = 0): Date {
  const d = new Date(
    Date.UTC(NOW.getUTCFullYear() - years, NOW.getUTCMonth(), NOW.getUTCDate()),
  );
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}

describe("applicant age on the producer's application views", () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("shows an adult who shows their age the exact age", () => {
    const preview = toTalentPreview(talent());
    expect(preview.ageYears).toBe(31);
    expect(preview.isMinor).toBe(false);
    expect(() => ApplicationTalentPreview.parse(preview)).not.toThrow();
  });

  it("nulls the age of a talent who turned on hide my age", () => {
    const preview = toTalentPreview(talent({ hideAge: true }));
    expect(preview).toHaveProperty("ageYears", null);
    expect(() => ApplicationTalentPreview.parse(preview)).not.toThrow();
  });

  it("nulls the age of a minor with guardian consent, and keeps isMinor on the card", () => {
    const preview = toTalentPreview(
      talent({
        isMinor: true,
        guardianConsentStatus: "APPROVED",
        dob: dobYearsAgo(16),
      }),
    );
    expect(preview).toHaveProperty("ageYears", null);
    expect(preview.isMinor).toBe(true);
  });

  it("nulls the age of a minor by flag even when the stored date of birth reads adult", () => {
    const preview = toTalentPreview(talent({ isMinor: true }));
    expect(preview).toHaveProperty("ageYears", null);
  });

  it("nulls the age when the flag is unset but the date of birth is under 18", () => {
    const preview = toTalentPreview(
      talent({ isMinor: false, dob: dobYearsAgo(16) }),
    );
    expect(preview).toHaveProperty("ageYears", null);
    // The flag is reported as stored; only the age is withheld.
    expect(preview.isMinor).toBe(false);
  });

  it("treats the 18th birthday as the line: the day before is hidden, the day itself is shown", () => {
    expect(applicantAge(talent({ dob: dobYearsAgo(18, 1) }))).toBeNull();
    expect(applicantAge(talent({ dob: dobYearsAgo(18) }))).toBe(18);
  });

  it("carries the hidden age as null on the producer embed, and no talent preview on the talent's own view", () => {
    const app = application(talent({ hideAge: true }));
    const producerView = toApplicationView(app, "producer");
    expect(producerView.talent).toHaveProperty("ageYears", null);
    expect(toApplicationView(app, "talent").talent).toBeNull();
    expect(toApplicationView(app, "none").talent).toBeNull();
  });

  it("carries an adult's age on the producer embed", () => {
    const producerView = toApplicationView(application(talent()), "producer");
    expect(producerView.talent?.ageYears).toBe(31);
  });
});

describe("a deleted talent on the producer's application views (Update 5)", () => {
  it("flags a talent inside the 30-day window and still shows the name", () => {
    const preview = toTalentPreview({
      ...talent({ deletedAt: new Date("2027-01-02T00:00:00Z") }),
      user: { erasedAt: null },
    });
    expect(preview.accountDeleted).toBe(true);
    expect(preview.displayName).toBe(talent().displayName);
  });

  it("reads an erased talent as a deleted account: no name, photo, age, gender or skill match", () => {
    const erased = {
      ...talent({
        deletedAt: new Date("2027-01-02T00:00:00Z"),
        displayName: "",
        dob: new Date(0),
        idVerifiedAt: new Date("2026-06-01T00:00:00Z"),
      }),
      user: { erasedAt: new Date("2027-02-01T12:20:00Z") },
    };
    const view = toApplicationView(application(erased), "producer");
    expect(view.talent).toEqual({
      id: erased.id,
      displayName: "",
      primaryPhotoUrl: null,
      city: "",
      governorate: "",
      ageYears: null,
      gender: null,
      categories: [],
      highlightSkills: [],
      isMinor: false,
      verifiedAt: null,
      accountDeleted: true,
    });
    expect(view.skillMatch).toBeNull();
  });

  it("leaves a live talent without the flag", () => {
    expect(toTalentPreview(talent()).accountDeleted).toBeUndefined();
  });
});
