import type { TalentProfile } from "@prisma/client";

import {
  BLOCKED_PRODUCERS_LIST_MAX,
  buildSkillIndex,
  SKILL_TAXONOMY_SEED,
  UpdateTalentProfileInput,
} from "@shared";

import { NotFoundError } from "../../common/errors/app-error";
import {
  ProducerNotApprovedForSearchError,
  ProducerNotVerifiedError,
  ProducerProfileRequiredError,
  TalentExternalCreditLimitError,
  TalentProfileExistsError,
  TalentProfileUnavailableError,
} from "../../common/errors/domain-errors";
import type { ProducerRepository } from "../producer/producer.repository";

import { SkillPickValidator } from "../skill-taxonomy/skill-picks";
import type { SkillTaxonomyService } from "../skill-taxonomy/skill-taxonomy.service";
import { GuardianMinors } from "../guardian/guardian-minors";

import { TalentService } from "./talent.service";
import { ProjectTypeTaxonomyService } from "../project-type-taxonomy/project-type-taxonomy.service";
import { ProjectTypeInvalidError } from "../project-type-taxonomy/project-type.errors";
import type { TalentRepository } from "./talent.repository";

type RepoMock = {
  findByUserId: jest.Mock;
  findById: jest.Mock;
  findBySlug: jest.Mock;
  create: jest.Mock;
  update: jest.Mock;
  searchPage: jest.Mock;
  searchPosition: jest.Mock;
  countMatches: jest.Mock;
  countWithout: jest.Mock;
  createExternalCredit: jest.Mock;
  deleteExternalCredit: jest.Mock;
  findBlockedProducerIds: jest.Mock;
  findBlockedProducers: jest.Mock;
  hasApplicationToProducer: jest.Mock;
  hasLiveApplicationToProducer: jest.Mock;
  hasAcceptedBookingWithProducer: jest.Mock;
  countReadinessCredits: jest.Mock;
  isSavedByProducer: jest.Mock;
};

// Sprint 3: TalentService now requires ProducerRepository for the
// canSearchTalent gate on search(). Tests that don't exercise search() pass
// a stub that will throw if accidentally invoked.
function makeProducerStub(verifiedAndSearchable = false) {
  return {
    findByUserId: jest.fn().mockResolvedValue(
      verifiedAndSearchable
        ? {
            id: "p1",
            userId: "u1",
            verified: true,
            verificationExpiresAt: null,
            canSearchTalent: true,
          }
        : null,
    ),
    findById: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
  };
}

// Round 3: skill picks validate against the live taxonomy; the frozen seed
// stands in for the database here, with one skill archived (the seed archives
// none since round 4 set 3 brought the voice skills back).
const ARCHIVED_SKILL = "تعليق صوتي";

function seedSkillPicks(): SkillPickValidator {
  const index = buildSkillIndex({
    ...SKILL_TAXONOMY_SEED,
    groups: SKILL_TAXONOMY_SEED.groups.map((g) => ({
      ...g,
      sections: g.sections.map((s) => ({
        ...s,
        skills: s.skills.map((k) =>
          k.value === ARCHIVED_SKILL ? { ...k, archived: true } : k,
        ),
      })),
    })),
  });
  return new SkillPickValidator({
    index: async () => index,
  } as unknown as SkillTaxonomyService);
}

function makeRepo(): RepoMock {
  return {
    findByUserId: jest.fn(),
    findById: jest.fn(),
    findBySlug: jest.fn(),
    create: jest.fn(),
    update: jest.fn(),
    searchPage: jest.fn(),
    searchPosition: jest.fn(),
    countMatches: jest.fn(),
    countWithout: jest.fn(),
    createExternalCredit: jest.fn(),
    deleteExternalCredit: jest.fn(),
    hasApplicationToProducer: jest.fn().mockResolvedValue(false),
    hasLiveApplicationToProducer: jest.fn().mockResolvedValue(false),
    hasAcceptedBookingWithProducer: jest.fn().mockResolvedValue(false),
    isSavedByProducer: jest.fn().mockResolvedValue(false),
    findBlockedProducerIds: jest.fn(),
    findBlockedProducers: jest.fn().mockResolvedValue([]),
    countReadinessCredits: jest.fn().mockResolvedValue(0),
  };
}

function baseProfile(overrides: Partial<TalentProfile> = {}): TalentProfile {
  const now = new Date("2026-04-18T00:00:00Z");
  return {
    hiddenAt: null,
    hiddenReason: null,
    hiddenBy: null,
    id: "t1",
    userId: "u1",
    displayName: "Layla",
    bio: null,
    categories: ["ACTOR"],
    dismissedPrompts: [],
    playingAgeMin: null,
    playingAgeMax: null,
    training: [],
    recentBrands: [],
    notOpenTo: [],
    chestCm: null,
    waistCm: null,
    hipsCm: null,
    inseamCm: null,
    shouldersCm: null,
    topSize: null,
    nationality: null,
    facialHair: null,
    remoteWork: null,
    workSchedule: null,
    actingExperience: null,
    commercialExperience: null,
    modelingExperience: null,
    specializations: [],
    actingGenres: [],
    rolePreferences: [],
    modelingPreferences: [],
    onCameraSpeaking: null,
    preferredIndustries: [],
    contentTypes: [],
    availabilityStatus: "OPEN",
    busyUntil: null,
    availableFrom: null,
    travelGovernorates: [],
    build: null,
    sectionsSavedAt: {},
    readyTabs: [],
    voiceActingBackFlaggedAt: null,
    gender: "FEMALE",
    dob: new Date("2000-04-18"),
    city: "Cairo",
    governorate: "Cairo",
    heightCm: null,
    languages: [],
    dialects: [],
    skills: [],
    skillsDetailed: [],
    openToTravel: false,
    completeness: 0,
    lastActiveAt: now,
    visibility: "PUBLIC",
    heldFromVisibility: null,
    hideAge: false,
    locationPrecision: "CITY",
    blockedProducers: [],
    invitationsSeenAt: null,
    socialLinks: [],
    isMinor: false,
    guardianName: null,
    guardianPhone: null,
    guardianConsentUrl: null,
    guardianConsentStatus: null,
    guardianSetupAt: null,
    stageName: null,
    slug: null,
    weightKg: null,
    clothingSize: null,
    shoeSizeEu: null,
    hairColor: null,
    hairTexture: null,
    hairLength: null,
    eyeColor: null,
    hasTattoo: null,
    tattooLocation: null,
    eyewear: null,
    hasBraces: null,
    isUnionMember: null,
    hasPassport: null,
    travelReadiness: null,
    fears: [],
    lookChanges: [],
    bloodType: null,
    maritalStatus: null,
    educationLevel: null,
    allergies: null,
    scars: null,
    skinTone: null,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    // Sprint 8: rating cache columns
    ratingAvg: null,
    ratingCount: 0,
    ratingRecommendPct: null,
    // ON-SET Phase 6: government-ID verification timestamp.
    idVerifiedAt: null,
    foundingTalentAt: null,
    ...overrides,
  };
}

// ON-SET Phase 9: TalentService emits ProfileUpdated when skills change so
// the application module can re-score the talent's live applications.
function makeEventsStub() {
  return {
    emitAsync: jest.fn(),
  } as unknown as import("@nestjs/event-emitter").EventEmitter2 & {
    emitAsync: jest.Mock;
  };
}

describe("TalentService", () => {
  it("creates a profile and marks minors", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(null);
    repo.create.mockImplementation(async (data) => ({ id: "t1", ...data }));

    const svc = new TalentService(
      repo as unknown as TalentRepository,
      makeProducerStub() as unknown as ProducerRepository,
      makeEventsStub(),
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
    );
    const created = await svc.createForUser("u1", {
      displayName: "Omar",
      dob: "2012-01-01T00:00:00Z",
      gender: "MALE",
      city: "Giza",
      governorate: "Giza",
      categories: ["ACTOR"],
      languages: ["ar"],
      dialects: [],
      skills: [],
      openToTravel: false,
    });

    expect(repo.create).toHaveBeenCalledTimes(1);
    expect((created as unknown as { isMinor: boolean }).isMinor).toBe(true);
  });

  it("mirrors skillsDetailed into the legacy skills column and defaults city (Phase 3 funnel)", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(null);
    repo.create.mockImplementation(async (data) => ({ id: "t1", ...data }));

    const svc = new TalentService(
      repo as unknown as TalentRepository,
      makeProducerStub() as unknown as ProducerRepository,
      makeEventsStub(),
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
    );
    // Canonical taxonomy values: 'جيتار' takes a PRO level; 'طبخ' is
    // unleveled (Practical group).
    await svc.createForUser("u1", {
      displayName: "Sara",
      dob: "1994-03-18T00:00:00Z",
      gender: "FEMALE",
      governorate: "Cairo",
      categories: ["ACTOR"],
      languages: ["ar"],
      dialects: [],
      skills: [],
      skillsDetailed: [{ skill: "جيتار", level: "احترافي" }, { skill: "طبخ" }],
      stageName: "Sara Star",
      weightKg: 60,
      openToTravel: false,
    });

    const data = repo.create.mock.calls[0][0];
    expect(data.skills).toEqual(["جيتار", "طبخ"]);
    expect(data.skillsDetailed).toEqual([
      { skill: "جيتار", level: "احترافي" },
      { skill: "طبخ" },
    ]);
    expect(data.city).toBe("");
    expect(data.stageName).toBe("Sara Star");
    expect(data.weightKg).toBe(60);
  });

  it("mirrors skillsDetailed on update too", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(
      baseProfile({ mediaAssets: [] } as unknown as TalentProfile),
    );
    repo.update.mockImplementation(async (id, data) => ({
      ...baseProfile(),
      ...data,
      id,
    }));

    const svc = new TalentService(
      repo as unknown as TalentRepository,
      makeProducerStub() as unknown as ProducerRepository,
      makeEventsStub(),
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
    );
    await svc.updateOwn("u1", {
      skillsDetailed: [{ skill: "بيانو", level: "هوبي" }],
    });

    const data = repo.update.mock.calls[0][1];
    expect(data.skills).toEqual(["بيانو"]);
    expect(data.skillsDetailed).toEqual([{ skill: "بيانو", level: "هوبي" }]);
  });

  // The five types (decision 2026-12-22): a build that shows the five sends
  // ACTOR back for a talent stored as EXTRA; the old answer stays.
  describe("a stored Extra on a categories write", () => {
    async function write(stored: string[], sent: string[]) {
      const repo = makeRepo();
      repo.findByUserId.mockResolvedValue(
        baseProfile({
          mediaAssets: [],
          categories: stored,
        } as unknown as TalentProfile),
      );
      repo.update.mockImplementation(async (id, data) => ({
        ...baseProfile(),
        ...data,
        id,
      }));
      const svc = new TalentService(
        repo as unknown as TalentRepository,
        makeProducerStub() as unknown as ProducerRepository,
        makeEventsStub(),
        seedSkillPicks(),
        GuardianMinors.fixed(false),
        { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
      );
      await svc.updateOwn(
        "u1",
        UpdateTalentProfileInput.parse({ categories: sent }),
      );
      return repo.update.mock.calls[0][1].categories;
    }

    it("is kept while the talent keeps Actor", async () => {
      expect(await write(["EXTRA"], ["ACTOR"])).toEqual(["ACTOR", "EXTRA"]);
    });

    it("goes with Actor", async () => {
      expect(await write(["ACTOR", "EXTRA"], ["MODEL"])).toEqual(["MODEL"]);
    });

    it("is stored as sent by a build that names it", async () => {
      expect(await write(["ACTOR"], ["EXTRA"])).toEqual(["EXTRA"]);
    });
  });

  // Round 3: picks are validated against the live taxonomy in the service.
  describe("skill picks against the taxonomy", () => {
    const service = (repo: RepoMock) =>
      new TalentService(
        repo as unknown as TalentRepository,
        makeProducerStub() as unknown as ProducerRepository,
        makeEventsStub(),
        seedSkillPicks(),
        GuardianMinors.fixed(false),
        { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
      );

    it("refuses an unknown skill or an off-scale level before writing", async () => {
      const repo = makeRepo();
      repo.findByUserId.mockResolvedValue(baseProfile());

      await expect(
        service(repo).updateOwn("u1", { skillsDetailed: [{ skill: "مجهول" }] }),
      ).rejects.toMatchObject({
        status: 400,
        params: { field: "skillsDetailed.0.skill" },
      });
      await expect(
        service(repo).updateOwn("u1", {
          skillsDetailed: [{ skill: "بيانو", level: "بطلاقة" }],
        }),
      ).rejects.toMatchObject({ params: { field: "skillsDetailed.0.level" } });
      expect(repo.update).not.toHaveBeenCalled();
    });

    it("refuses a new pick of an archived skill on create", async () => {
      const repo = makeRepo();
      repo.findByUserId.mockResolvedValue(null);

      await expect(
        service(repo).createForUser("u1", {
          displayName: "Sara",
          dob: "1994-03-18T00:00:00Z",
          gender: "FEMALE",
          governorate: "Cairo",
          categories: ["ACTOR"],
          languages: [],
          dialects: [],
          skills: [],
          skillsDetailed: [{ skill: "تعليق صوتي" }],
          openToTravel: false,
        }),
      ).rejects.toMatchObject({ params: { field: "skillsDetailed.0.skill" } });
      expect(repo.create).not.toHaveBeenCalled();
    });

    it("keeps archived and legacy picks the talent already holds", async () => {
      const repo = makeRepo();
      repo.findByUserId.mockResolvedValue(
        baseProfile({
          skills: ["رقص"],
          skillsDetailed: [{ skill: "تعليق صوتي" }],
        } as unknown as TalentProfile),
      );
      repo.update.mockImplementation(async (id, data) => ({
        ...baseProfile(),
        ...data,
        id,
      }));

      await service(repo).updateOwn("u1", {
        skillsDetailed: [{ skill: "تعليق صوتي" }, { skill: "رقص" }],
      });

      expect(repo.update.mock.calls[0][1].skills).toEqual([
        "تعليق صوتي",
        "رقص",
      ]);
    });

    // Round 4 set 3: null clears a level; an omitted level survives only on
    // BACKGROUND / LICENCE sections (a set-2 build drops those levels).
    it("stores the resolved picks: null clears, omitted keeps new-scale levels", async () => {
      const licensed = buildSkillIndex({
        ...SKILL_TAXONOMY_SEED,
        groups: SKILL_TAXONOMY_SEED.groups.map((g) => ({
          ...g,
          sections: g.sections.map((s) =>
            g.slug === "drive" ? { ...s, levels: "LICENCE" as const } : s,
          ),
        })),
      });
      const svc = new TalentService(
        makeRepo() as unknown as TalentRepository,
        makeProducerStub() as unknown as ProducerRepository,
        makeEventsStub(),
        new SkillPickValidator({
          index: async () => licensed,
        } as unknown as SkillTaxonomyService),
        GuardianMinors.fixed(false),
        { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
      );
      const repo = (svc as unknown as { repo: RepoMock }).repo;
      repo.findByUserId.mockResolvedValue(
        baseProfile({
          skills: ["موتوسيكل", "بيانو"],
          skillsDetailed: [
            { skill: "موتوسيكل", level: "معايا رخصة" },
            { skill: "بيانو", level: "هوبي" },
          ],
        } as unknown as TalentProfile),
      );
      repo.update.mockImplementation(async (id, data) => ({
        ...baseProfile(),
        ...data,
        id,
      }));

      await svc.updateOwn("u1", {
        skillsDetailed: [{ skill: "موتوسيكل" }, { skill: "بيانو" }],
      });
      await svc.updateOwn("u1", {
        skillsDetailed: [{ skill: "موتوسيكل", level: null }],
      });

      expect(repo.update.mock.calls[0][1].skillsDetailed).toStrictEqual([
        { skill: "موتوسيكل", level: "معايا رخصة" },
        { skill: "بيانو" },
      ]);
      expect(repo.update.mock.calls[0][1].skills).toEqual([
        "موتوسيكل",
        "بيانو",
      ]);
      expect(repo.update.mock.calls[1][1].skillsDetailed).toStrictEqual([
        { skill: "موتوسيكل" },
      ]);
    });
  });

  // ON-SET Phase 9 — the link that keeps the applicant ranking honest. The
  // application module listens for this; without the emit, a talent who adds
  // a skill keeps ranking on every sent application as though they had not.
  it("emits ProfileUpdated with the post-write skills when they change", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(baseProfile());
    repo.update.mockImplementation(async (id, data) => ({
      ...baseProfile(),
      ...data,
      id,
    }));
    const events = { emitAsync: jest.fn() };

    const svc = new TalentService(
      repo as unknown as TalentRepository,
      makeProducerStub() as unknown as ProducerRepository,
      events as unknown as import("@nestjs/event-emitter").EventEmitter2,
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
    );
    await svc.updateOwn("u1", { skills: ["بيانو"] });

    expect(events.emitAsync).toHaveBeenCalledWith(
      "profile.updated",
      expect.objectContaining({ userId: "u1", skills: ["بيانو"] }),
    );
  });

  it("does NOT emit when the patch left skills alone", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(baseProfile());
    repo.update.mockImplementation(async (id, data) => ({
      ...baseProfile(),
      ...data,
      id,
    }));
    const events = { emitAsync: jest.fn() };

    const svc = new TalentService(
      repo as unknown as TalentRepository,
      makeProducerStub() as unknown as ProducerRepository,
      events as unknown as import("@nestjs/event-emitter").EventEmitter2,
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
    );
    await svc.updateOwn("u1", { bio: "مجرد تحديث نبذة" });

    expect(events.emitAsync).not.toHaveBeenCalled();
  });

  it("redacts contact details from the bio (Q1.3, QA T-19)", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(baseProfile());
    const svc = new TalentService(
      repo as unknown as TalentRepository,
      makeProducerStub() as unknown as ProducerRepository,
      makeEventsStub(),
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
    );
    await svc.updateOwn("u1", {
      bio: "Actor since 2015. Call 01011122233 or me@mail.com",
    });

    expect(repo.update).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        bio: "Actor since 2015. Call [hidden] or [hidden]",
      }),
      expect.anything(),
    );
  });

  it("rejects duplicate profile creation", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(baseProfile());
    const svc = new TalentService(
      repo as unknown as TalentRepository,
      makeProducerStub() as unknown as ProducerRepository,
      makeEventsStub(),
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
    );
    await expect(
      svc.createForUser("u1", {
        displayName: "x",
        dob: "2000-01-01T00:00:00Z",
        gender: "MALE",
        city: "Cairo",
        governorate: "Cairo",
        categories: ["ACTOR"],
        languages: [],
        dialects: [],
        skills: [],
        openToTravel: false,
      }),
    ).rejects.toBeInstanceOf(TalentProfileExistsError);
  });

  it("updates own profile and recomputes completeness", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(
      baseProfile({ mediaAssets: [] } as unknown as TalentProfile),
    );
    repo.update.mockImplementation(async (id, data) => ({
      ...baseProfile(),
      ...data,
      id,
    }));

    const svc = new TalentService(
      repo as unknown as TalentRepository,
      makeProducerStub() as unknown as ProducerRepository,
      makeEventsStub(),
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
    );
    const updated = await svc.updateOwn("u1", {
      displayName: "New Name",
      bio: "A longer bio that exceeds the twenty character threshold.",
      categories: ["ACTOR"],
      skills: ["a", "b", "c"],
      languages: ["ar"],
    });

    expect(
      (updated as unknown as { completeness: number }).completeness,
    ).toBeGreaterThan(0);
  });

  it("throws NotFound when updating a non-existent profile", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(null);
    const svc = new TalentService(
      repo as unknown as TalentRepository,
      makeProducerStub() as unknown as ProducerRepository,
      makeEventsStub(),
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
    );
    await expect(svc.updateOwn("u1", { bio: "x" })).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it("public view hides age for minors", async () => {
    const repo = makeRepo();
    // Guardian consent on file — the profile is publicly readable and the
    // age is still suppressed. (An UNCONSENTED minor is not readable at
    // all; that is asserted separately below.)
    repo.findById.mockResolvedValue(
      baseProfile({ isMinor: true, guardianConsentStatus: "APPROVED" }),
    );
    const svc = new TalentService(
      repo as unknown as TalentRepository,
      makeProducerStub() as unknown as ProducerRepository,
      makeEventsStub(),
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
    );
    const view = await svc.getPublicView("t1");
    expect(view.age).toBeNull();
    expect(view.ageBucket).toBeNull();
  });

  it("public view hides city when locationPrecision=GOVERNORATE", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(
      baseProfile({ locationPrecision: "GOVERNORATE" }),
    );
    const svc = new TalentService(
      repo as unknown as TalentRepository,
      makeProducerStub() as unknown as ProducerRepository,
      makeEventsStub(),
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
    );
    const view = await svc.getPublicView("t1");
    expect(view.city).toBeNull();
  });

  it("hides (404s) the public view when profile is HIDDEN and viewer is not owner", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(baseProfile({ visibility: "HIDDEN" }));
    const svc = new TalentService(
      repo as unknown as TalentRepository,
      makeProducerStub() as unknown as ProducerRepository,
      makeEventsStub(),
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
    );
    await expect(
      svc.getPublicView("t1", { userId: "otherUser", role: "TALENT" }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("hides the public view from non-owners for every non-PUBLIC state", async () => {
    // Parity with producer search (talent.repository search()): soft-deleted,
    // APPLICATIONS_ONLY and unconsented-minor profiles are all unreadable to
    // a non-owner. The share slug turns the id into a URL people paste into
    // chats, so these two paths have to agree.
    const cases = [
      { deletedAt: new Date("2026-01-01T00:00:00Z") },
      { visibility: "APPLICATIONS_ONLY" as const },
      { isMinor: true, guardianConsentStatus: null },
      { isMinor: true, guardianConsentStatus: "PENDING" as const },
    ];
    for (const overrides of cases) {
      const repo = makeRepo();
      repo.findById.mockResolvedValue(baseProfile(overrides));
      repo.findBySlug.mockResolvedValue(baseProfile(overrides));
      const svc = new TalentService(
        repo as unknown as TalentRepository,
        makeProducerStub() as unknown as ProducerRepository,
        makeEventsStub(),
        seedSkillPicks(),
        GuardianMinors.fixed(false),
        { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
      );
      await expect(
        svc.getPublicView("t1", { userId: "otherUser", role: "TALENT" }),
      ).rejects.toBeInstanceOf(NotFoundError);
      await expect(
        svc.getPublicViewBySlug("some-slug", {
          userId: "otherUser",
          role: "TALENT",
        }),
      ).rejects.toBeInstanceOf(NotFoundError);
    }
  });

  it("redacts sensitive comp-card attributes from non-owners", async () => {
    const sensitive = {
      bloodType: "O_POS" as const,
      allergies: "peanuts",
      scars: "left forearm",
      hasTattoo: true,
      tattooLocation: "inner wrist",
      maritalStatus: "SINGLE" as const,
      educationLevel: "BACHELORS" as const,
      fears: ["مرتفعات"],
    };
    const repo = makeRepo();
    repo.findById.mockResolvedValue(baseProfile(sensitive));
    const svc = new TalentService(
      repo as unknown as TalentRepository,
      makeProducerStub() as unknown as ProducerRepository,
      makeEventsStub(),
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
    );

    const stranger = await svc.getPublicView("t1", {
      userId: "otherUser",
      role: "TALENT",
    });
    // Profile phase B2: absent, not null.
    expect(stranger).not.toHaveProperty("bloodType");
    expect(stranger).not.toHaveProperty("allergies");
    expect(stranger.scars).toBeNull();
    expect(stranger.tattooLocation).toBeNull();
    expect(stranger).not.toHaveProperty("maritalStatus");
    expect(stranger).not.toHaveProperty("educationLevel");
    expect(stranger.fears).toEqual([]);
    // Casting-relevant attributes stay public.
    expect(stranger.hasTattoo).toBe(true);

    const owner = await svc.getPublicView("t1", {
      userId: "u1",
      role: "TALENT",
    });
    expect(owner.bloodType).toBe("O_POS");
    expect(owner.allergies).toBe("peanuts");
    expect(owner.fears).toEqual(["مرتفعات"]);
    expect(owner.tattooLocation).toBe("inner wrist");
  });

  it("allows owner to view a HIDDEN profile", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(baseProfile({ visibility: "HIDDEN" }));
    const svc = new TalentService(
      repo as unknown as TalentRepository,
      makeProducerStub() as unknown as ProducerRepository,
      makeEventsStub(),
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
    );
    const view = await svc.getPublicView("t1", {
      userId: "u1",
      role: "TALENT",
    });
    expect(view.id).toBe("t1");
  });
});

// =============================================================================
// ON-SET Phase 4 — slug generation, travelReadiness→openToTravel derivation,
// comp-card passthrough, by-slug reads, external credits.
// =============================================================================
describe("TalentService — Phase 4 comp-card", () => {
  function makeSvc(repo: RepoMock) {
    return new TalentService(
      repo as unknown as TalentRepository,
      makeProducerStub() as unknown as ProducerRepository,
      makeEventsStub(),
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
    );
  }

  function createInput(overrides: Record<string, unknown> = {}) {
    return {
      displayName: "Layla Hassan",
      dob: "1994-03-18T00:00:00Z",
      gender: "FEMALE",
      governorate: "Cairo",
      categories: ["ACTOR"],
      languages: ["ar"],
      dialects: [],
      skills: [],
      openToTravel: false,
      ...overrides,
    } as never;
  }

  it("passes the slug base derived from displayName to the repository create", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(null);
    repo.create.mockImplementation(async (data) => ({ id: "t1", ...data }));
    const svc = makeSvc(repo);

    await svc.createForUser("u1", createInput());

    expect(repo.create.mock.calls[0][1]).toBe("layla-hassan");
  });

  it("derives an Arabic slug base and the talent fallback for degenerate names", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(null);
    repo.create.mockImplementation(async (data) => ({ id: "t1", ...data }));
    const svc = makeSvc(repo);

    await svc.createForUser("u1", createInput({ displayName: "ليلى حسن" }));
    expect(repo.create.mock.calls[0][1]).toBe("ليلى-حسن");

    await svc.createForUser("u2", createInput({ displayName: "@#" }));
    expect(repo.create.mock.calls[1][1]).toBe("talent");
  });

  it("derives openToTravel from travelReadiness on create", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(null);
    repo.create.mockImplementation(async (data) => ({ id: "t1", ...data }));
    const svc = makeSvc(repo);

    await svc.createForUser(
      "u1",
      createInput({ travelReadiness: "ALL_EGYPT", openToTravel: false }),
    );
    expect(repo.create.mock.calls[0][0]).toMatchObject({
      travelReadiness: "ALL_EGYPT",
      openToTravel: true,
    });

    await svc.createForUser(
      "u2",
      createInput({ travelReadiness: "OWN_GOVERNORATE", openToTravel: true }),
    );
    expect(repo.create.mock.calls[1][0]).toMatchObject({
      travelReadiness: "OWN_GOVERNORATE",
      openToTravel: false,
    });
  });

  it("derives openToTravel from travelReadiness on update (derived wins over the legacy boolean)", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(
      baseProfile({ mediaAssets: [] } as unknown as TalentProfile),
    );
    repo.update.mockImplementation(async (id, data) => ({
      ...baseProfile(),
      ...data,
      id,
    }));
    const svc = makeSvc(repo);

    await svc.updateOwn("u1", {
      travelReadiness: "INTERNATIONAL",
      openToTravel: false,
    } as never);

    expect(repo.update.mock.calls[0][1]).toMatchObject({
      travelReadiness: "INTERNATIONAL",
      openToTravel: true,
    });
  });

  it("passes comp-card attributes through on update and scores the attributes item at ≥8 fields", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(
      baseProfile({ mediaAssets: [] } as unknown as TalentProfile),
    );
    repo.update.mockImplementation(async (id, data) => ({
      ...baseProfile(),
      ...data,
      id,
    }));
    const svc = makeSvc(repo);

    await svc.updateOwn("u1", {
      skinTone: "WHEAT",
      clothingSize: "M",
      shoeSizeEu: 42,
      hairColor: "BLACK",
      hairTexture: "WAVY",
      hairLength: "SHORT",
      eyeColor: "BROWN",
      hasTattoo: false,
    } as never);

    const data = repo.update.mock.calls[0][1];
    expect(data).toMatchObject({
      skinTone: "WHEAT",
      shoeSizeEu: 42,
      hasTattoo: false,
    });
    // baseProfile fills display_name (5) + categories (5); the 8 attribute
    // fields add the attributes item (10) → 20.
    expect(data.completeness).toBe(20);
  });

  it("getPublicViewBySlug mirrors by-id branching (404 miss, 404 hidden, owner allowed)", async () => {
    const repo = makeRepo();
    repo.findBySlug.mockResolvedValue(null);
    const svc = makeSvc(repo);
    await expect(svc.getPublicViewBySlug("nope")).rejects.toBeInstanceOf(
      NotFoundError,
    );

    repo.findBySlug.mockResolvedValue(baseProfile({ visibility: "HIDDEN" }));
    // 404, not 403: a distinguishable "hidden" status confirms the slug
    // belongs to a real account to anyone holding a stale share link.
    await expect(
      svc.getPublicViewBySlug("layla-abc123", {
        userId: "otherUser",
        role: "TALENT",
      }),
    ).rejects.toBeInstanceOf(NotFoundError);

    const view = await svc.getPublicViewBySlug("layla-abc123", {
      userId: "u1",
      role: "TALENT",
    });
    expect(view.id).toBe("t1");
  });
});

// Round 4 set 3 (decision 5, contract §1.3): a profile write that answers a
// one-time prompt records it as handled in the same write, so the prompt
// never comes back, whatever a later write sends.
describe("TalentService.updateOwn — one-time prompts", () => {
  const FLAGGED_AT = new Date("2026-12-16T10:00:00.000Z");

  async function patchCategories(
    current: Partial<TalentProfile>,
    input: Parameters<TalentService["updateOwn"]>[1],
  ): Promise<Record<string, unknown>> {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(
      baseProfile({ mediaAssets: [], ...current } as unknown as TalentProfile),
    );
    repo.update.mockImplementation(async (id, data) => ({
      ...baseProfile(current),
      ...data,
      id,
    }));
    const svc = new TalentService(
      repo as unknown as TalentRepository,
      makeProducerStub() as unknown as ProducerRepository,
      makeEventsStub(),
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
    );
    await svc.updateOwn("u1", input);
    expect(repo.update).toHaveBeenCalledTimes(1);
    return repo.update.mock.calls[0][1];
  }

  it("records MODELING_KIND when MODEL is replaced by a kind", async () => {
    const data = await patchCategories(
      { categories: ["ACTOR", "MODEL"] },
      { categories: ["ACTOR", "FASHION_MODEL"] },
    );
    expect(data.categories).toEqual(["ACTOR", "FASHION_MODEL"]);
    expect(data.dismissedPrompts).toEqual({ push: ["MODELING_KIND"] });
  });

  it("records VOICE_ACTING_BACK when a flagged talent adds VOICE_OVER", async () => {
    const data = await patchCategories(
      { categories: ["ACTOR"], voiceActingBackFlaggedAt: FLAGGED_AT },
      { categories: ["ACTOR", "VOICE_OVER"] },
    );
    expect(data.dismissedPrompts).toEqual({ push: ["VOICE_ACTING_BACK"] });
  });

  it("records both when one write answers both", async () => {
    const data = await patchCategories(
      { categories: ["MODEL"], voiceActingBackFlaggedAt: FLAGGED_AT },
      { categories: ["PARTS_MODEL", "VOICE_OVER"] },
    );
    expect(data.dismissedPrompts).toEqual({
      push: ["MODELING_KIND", "VOICE_ACTING_BACK"],
    });
  });

  it("writes nothing to dismissedPrompts when no prompt is answered", async () => {
    // Unflagged talent adding VOICE_OVER; MODEL kept; already handled.
    type Input = Parameters<TalentService["updateOwn"]>[1];
    const cases: Array<[Partial<TalentProfile>, Input["categories"]]> = [
      [{ categories: ["ACTOR"] }, ["ACTOR", "VOICE_OVER"]],
      [{ categories: ["MODEL"] }, ["MODEL", "EXTRA"]],
      [
        {
          categories: ["MODEL"],
          voiceActingBackFlaggedAt: FLAGGED_AT,
          dismissedPrompts: ["MODELING_KIND", "VOICE_ACTING_BACK"],
        },
        ["BEAUTY_MODEL", "VOICE_OVER"],
      ],
    ];
    for (const [current, categories] of cases) {
      const data = await patchCategories(current, { categories });
      expect(data).not.toHaveProperty("dismissedPrompts");
    }
  });

  it("leaves prompts alone on a write without categories", async () => {
    const data = await patchCategories(
      { categories: ["MODEL"], voiceActingBackFlaggedAt: FLAGGED_AT },
      { bio: "تحديث" },
    );
    expect(data).not.toHaveProperty("dismissedPrompts");
  });
});

describe("TalentService — external credits", () => {
  function makeSvc(
    repo: RepoMock,
    settable: jest.Mock = jest.fn(async (key: string) => ({ key })),
  ) {
    return new TalentService(
      repo as unknown as TalentRepository,
      makeProducerStub() as unknown as ProducerRepository,
      makeEventsStub(),
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable } as unknown as ProjectTypeTaxonomyService,
    );
  }

  // Design profile fields: the credit's format and billing.
  it("stores a live project type key and the billing with a credit", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(baseProfile());
    repo.createExternalCredit.mockResolvedValue({
      id: "ec2",
      talentId: "t1",
      title: "The Silent Room",
      url: null,
      year: 2026,
      client: null,
      note: null,
      projectTypeKey: "short_film",
      billing: "SUPPORTING",
      createdAt: new Date("2026-12-01T00:00:00Z"),
    });
    const settable = jest.fn(async (key: string) => ({ key }));
    const svc = makeSvc(repo, settable);

    const view = await svc.addExternalCredit("u1", {
      title: "The Silent Room",
      year: 2026,
      projectTypeKey: "short_film",
      billing: "SUPPORTING",
    });

    expect(settable).toHaveBeenCalledWith("short_film");
    expect(repo.createExternalCredit).toHaveBeenCalledWith(
      "t1",
      expect.objectContaining({
        projectTypeKey: "short_film",
        billing: "SUPPORTING",
      }),
      10,
    );
    expect(view).toMatchObject({
      projectTypeKey: "short_film",
      billing: "SUPPORTING",
    });
  });

  it("refuses an unknown or archived project type and stores nothing", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(baseProfile());
    const settable = jest.fn(async (key: string) => {
      throw new ProjectTypeInvalidError(key, true);
    });
    const svc = makeSvc(repo, settable);

    await expect(
      svc.addExternalCredit("u1", {
        title: "Old show",
        projectTypeKey: "archived_type",
      }),
    ).rejects.toMatchObject({ code: "PROJECT_TYPE_INVALID", status: 400 });
    expect(repo.createExternalCredit).not.toHaveBeenCalled();
  });

  it("does not look up a project type when the credit has none", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(baseProfile());
    repo.createExternalCredit.mockResolvedValue({
      id: "ec3",
      talentId: "t1",
      title: "Ad",
      url: null,
      year: null,
      client: null,
      note: null,
      projectTypeKey: null,
      billing: null,
      createdAt: new Date("2026-12-01T00:00:00Z"),
    });
    const settable = jest.fn();
    await makeSvc(repo, settable).addExternalCredit("u1", { title: "Ad" });
    expect(settable).not.toHaveBeenCalled();
  });

  it("creates a credit under the cap and returns the mapped view", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(baseProfile());
    repo.createExternalCredit.mockResolvedValue({
      id: "ec1",
      talentId: "t1",
      title: "Feature film",
      url: "https://vimeo.com/x",
      year: 2024,
      client: null,
      note: null,
      createdAt: new Date("2026-08-01T00:00:00Z"),
    });
    const svc = makeSvc(repo);

    const view = await svc.addExternalCredit("u1", {
      title: "Feature film",
      url: "https://vimeo.com/x",
      year: 2024,
    });

    expect(repo.createExternalCredit).toHaveBeenCalledWith(
      "t1",
      {
        title: "Feature film",
        url: "https://vimeo.com/x",
        year: 2024,
        client: null,
        note: null,
        projectTypeKey: null,
        billing: null,
      },
      10,
    );
    expect(view).toEqual({
      id: "ec1",
      title: "Feature film",
      url: "https://vimeo.com/x",
      year: 2024,
      client: null,
      note: null,
      projectTypeKey: null,
      billing: null,
    });
  });

  it("throws TalentExternalCreditLimitError when the cap is reached", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(baseProfile());
    repo.createExternalCredit.mockResolvedValue(null); // repo signals cap hit
    const svc = makeSvc(repo);

    await expect(
      svc.addExternalCredit("u1", { title: "One too many" }),
    ).rejects.toBeInstanceOf(TalentExternalCreditLimitError);
  });

  it("deletes an owned credit and 404s on not-found-or-not-owned", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(baseProfile());
    repo.deleteExternalCredit.mockResolvedValueOnce(1);
    const svc = makeSvc(repo);

    await expect(
      svc.deleteExternalCredit("u1", "ec1"),
    ).resolves.toBeUndefined();
    expect(repo.deleteExternalCredit).toHaveBeenCalledWith("t1", "ec1");

    repo.deleteExternalCredit.mockResolvedValueOnce(0);
    await expect(
      svc.deleteExternalCredit("u1", "ec-foreign"),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("404s when the caller has no talent profile", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(null);
    const svc = makeSvc(repo);
    await expect(
      svc.addExternalCredit("u1", { title: "No profile" }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(svc.deleteExternalCredit("u1", "ec1")).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

// =============================================================================
// Sprint 3 — TalentService.search + canSearchTalent gate
// =============================================================================
/** Repository rows as searchPage hits: exact matches, default order keys. */
function hitsOf<T extends { id: string; lastActiveAt: Date }>(rows: T[]) {
  return rows.map((talent) => ({
    talent,
    exact: true,
    position: [talent.lastActiveAt, talent.id],
  }));
}

describe("TalentService.search", () => {
  it("throws ProducerProfileRequiredError when actor has no producer profile", async () => {
    const repo = makeRepo();
    const producers = makeProducerStub(false); // no profile
    producers.findByUserId.mockResolvedValue(null);
    const svc = new TalentService(
      repo as unknown as TalentRepository,
      producers as unknown as ProducerRepository,
      makeEventsStub(),
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
    );

    await expect(
      svc.search("u1", { limit: 20 } as never),
    ).rejects.toBeInstanceOf(ProducerProfileRequiredError);
    expect(repo.searchPage).not.toHaveBeenCalled();
  });

  it("throws ProducerNotApprovedForSearchError when canSearchTalent is false", async () => {
    const repo = makeRepo();
    const producers = makeProducerStub(false);
    producers.findByUserId.mockResolvedValue({
      id: "p1",
      userId: "u1",
      verified: true,
      verificationExpiresAt: null,
      canSearchTalent: false, // gate is closed
    });
    const svc = new TalentService(
      repo as unknown as TalentRepository,
      producers as unknown as ProducerRepository,
      makeEventsStub(),
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
    );

    await expect(
      svc.search("u1", { limit: 20 } as never),
    ).rejects.toBeInstanceOf(ProducerNotApprovedForSearchError);
    expect(repo.searchPage).not.toHaveBeenCalled();
  });

  it("returns paginated results when gate is open", async () => {
    const repo = makeRepo();
    // 21 rows (limit + 1) so the service knows there's more.
    const fakeRows = Array.from({ length: 21 }, (_, i) => ({
      id: `t${i + 1}`,
      userId: `u${i + 1}`,
      displayName: `Talent ${i + 1}`,
      categories: ["ACTOR"],
      gender: "FEMALE",
      city: "Cairo",
      governorate: "Cairo",
      visibility: "PUBLIC",
      languages: [],
      dialects: [],
      skills: [],
      bio: null,
      heightCm: null,
      isMinor: false,
      blockedProducers: [],
      hideAge: false,
      locationPrecision: "CITY",
      completeness: 50,
      dob: new Date("2000-01-01"),
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
      lastActiveAt: new Date(),
      verifiedAt: null,
      mediaAssets: [],
      openToTravel: false,
    }));
    repo.searchPage.mockResolvedValue(hitsOf(fakeRows));
    const producers = makeProducerStub(true);
    const svc = new TalentService(
      repo as unknown as TalentRepository,
      producers as unknown as ProducerRepository,
      makeEventsStub(),
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
    );

    const result = await svc.search("u1", { limit: 20 } as never);

    // No cursor: the first page, limit rows (the repo reads one more).
    expect(repo.searchPage).toHaveBeenCalledWith(
      expect.objectContaining({ requestingProducerId: "p1" }),
      { sort: "DEFAULT", maybe: false, readyTabs: null },
      undefined,
      20,
    );
    expect(result.items).toHaveLength(20);
    expect(result.nextCursor).not.toBeNull();
  });

  it("passes the name query to the repository as nameQuery", async () => {
    const repo = makeRepo();
    repo.searchPage.mockResolvedValue([]);
    const svc = new TalentService(
      repo as unknown as TalentRepository,
      makeProducerStub(true) as unknown as ProducerRepository,
      makeEventsStub(),
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
    );

    await svc.search("u1", { limit: 20, q: "nour" } as never);

    expect(repo.searchPage.mock.calls[0][0]).toMatchObject({
      nameQuery: "nour",
    });
  });

  it("returns null nextCursor when fewer rows than limit are returned", async () => {
    const repo = makeRepo();
    repo.searchPage.mockResolvedValue([]); // zero rows
    const producers = makeProducerStub(true);
    const svc = new TalentService(
      repo as unknown as TalentRepository,
      producers as unknown as ProducerRepository,
      makeEventsStub(),
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
    );

    const result = await svc.search("u1", { limit: 20 } as never);

    expect(result.items).toEqual([]);
    expect(result.nextCursor).toBeNull();
  });

  // B3: the repository turns the range into dob bounds (talent.repository
  // .spec.ts covers the conversion); the service hands it over in years.
  it("passes the age range to the repo in years, either end open", async () => {
    const repo = makeRepo();
    repo.searchPage.mockResolvedValue([]);
    const producers = makeProducerStub(true);
    producers.findByUserId.mockResolvedValue({
      id: "p1",
      userId: "u1",
      verified: true,
      verificationExpiresAt: null,
      canSearchTalent: true,
    });
    const svc = new TalentService(
      repo as unknown as TalentRepository,
      producers as unknown as ProducerRepository,
      makeEventsStub(),
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
    );

    await svc.search("u1", { ageMin: 25, ageMax: 35, limit: 20 } as never);
    await svc.search("u1", { ageMin: 30, limit: 20 } as never);
    await svc.search("u1", { ageMax: 40, limit: 20 } as never);
    await svc.search("u1", { limit: 20 } as never);

    const ranges = repo.searchPage.mock.calls.map(([arg]) => arg.ageRange);
    expect(ranges).toEqual([
      { min: 25, max: 35 },
      { min: 30, max: undefined },
      { min: undefined, max: 40 },
      { min: undefined, max: undefined },
    ]);
    for (const [arg] of repo.searchPage.mock.calls) {
      expect(arg).not.toHaveProperty("dobMin");
      expect(arg).not.toHaveProperty("dobMax");
    }
  });

  it("passes openToTravel through to the repo when set", async () => {
    const repo = makeRepo();
    repo.searchPage.mockResolvedValue([]);
    const producers = makeProducerStub(true);
    producers.findByUserId.mockResolvedValue({
      id: "p1",
      userId: "u1",
      verified: true,
      verificationExpiresAt: null,
      canSearchTalent: true,
    });
    const svc = new TalentService(
      repo as unknown as TalentRepository,
      producers as unknown as ProducerRepository,
      makeEventsStub(),
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
    );

    await svc.search("u1", { openToTravel: true, limit: 20 } as never);

    expect(repo.searchPage.mock.calls[0][0]).toMatchObject({
      openToTravel: true,
    });
  });

  it("passes the requesting producer id to the repo so reciprocal blocks can be honored", async () => {
    const repo = makeRepo();
    repo.searchPage.mockResolvedValue([]);
    const producers = makeProducerStub(true);
    producers.findByUserId.mockResolvedValue({
      id: "p1",
      userId: "u1",
      verified: true,
      verificationExpiresAt: null,
      canSearchTalent: true,
    });
    const svc = new TalentService(
      repo as unknown as TalentRepository,
      producers as unknown as ProducerRepository,
      makeEventsStub(),
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
    );

    await svc.search("u1", { limit: 20 } as never);

    expect(repo.searchPage.mock.calls[0][0]).toMatchObject({
      requestingProducerId: "p1",
    });
  });

  it("projects results to the compact TalentSearchRow shape (no bio / skills)", async () => {
    const repo = makeRepo();
    repo.searchPage.mockResolvedValue(
      hitsOf([
        {
          id: "t1",
          userId: "u1",
          displayName: "Sara",
          categories: ["ACTOR"],
          gender: "FEMALE",
          city: "Cairo",
          governorate: "Cairo",
          visibility: "PUBLIC",
          languages: ["Arabic"],
          dialects: ["EGYPTIAN"],
          skills: ["stage-combat"],
          bio: "A long bio that should not appear in the search row.",
          heightCm: 170,
          isMinor: false,
          blockedProducers: [],
          hideAge: false,
          locationPrecision: "CITY",
          completeness: 80,
          dob: new Date("1995-06-12T00:00:00Z"),
          createdAt: new Date(),
          updatedAt: new Date(),
          deletedAt: null,
          lastActiveAt: new Date(),
          mediaAssets: [],
          openToTravel: false,
        },
      ]),
    );
    const producers = makeProducerStub(true);
    const svc = new TalentService(
      repo as unknown as TalentRepository,
      producers as unknown as ProducerRepository,
      makeEventsStub(),
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
    );

    const result = await svc.search("u1", { limit: 20 } as never);

    expect(result.items).toHaveLength(1);
    const row = result.items[0]!;
    expect(row).not.toHaveProperty("bio");
    expect(row).not.toHaveProperty("skills");
    expect(row).not.toHaveProperty("voiceSamples");
    expect(row).toMatchObject({
      id: "t1",
      displayName: "Sara",
      governorate: "Cairo",
    });
  });
});

// =============================================================================
// Q1.7 (QA F-21 / P-14) — who may open a full talent profile
// =============================================================================

describe("TalentService.getPublicView — producer gating", () => {
  function producerStub(
    profile: { id: string; userId: string; canSearchTalent: boolean } | null,
  ) {
    // Verified by default: the lock under test is the search lock.
    return {
      findByUserId: jest
        .fn()
        .mockResolvedValue(
          profile
            ? { verified: true, verificationExpiresAt: null, ...profile }
            : null,
        ),
    };
  }
  function makeSvc(repo: RepoMock, producer: ReturnType<typeof producerStub>) {
    return new TalentService(
      repo as unknown as TalentRepository,
      producer as unknown as ProducerRepository,
      makeEventsStub(),
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
    );
  }
  const PRODUCER_VIEWER = { userId: "u-prod", role: "PRODUCER" as const };

  it("hides the profile (404 TALENT_PROFILE_UNAVAILABLE) from a producer the talent has blocked", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(baseProfile({ blockedProducers: ["p9"] }));
    const svc = makeSvc(
      repo,
      producerStub({ id: "p9", userId: "u-prod", canSearchTalent: true }),
    );
    await expect(
      svc.getPublicView("t1", PRODUCER_VIEWER),
    ).rejects.toMatchObject({
      code: "TALENT_PROFILE_UNAVAILABLE",
      status: 404,
    });
  });

  it("refuses a producer who has not unlocked talent search and has no applicant relation", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(baseProfile());
    const svc = makeSvc(
      repo,
      producerStub({ id: "p9", userId: "u-prod", canSearchTalent: false }),
    );
    await expect(
      svc.getPublicView("t1", PRODUCER_VIEWER),
    ).rejects.toBeInstanceOf(ProducerNotApprovedForSearchError);
    expect(repo.hasApplicationToProducer).toHaveBeenCalledWith("t1", "p9");
  });

  it("tells an unverified, locked producer to verify (PRODUCER_NOT_VERIFIED)", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(baseProfile());
    const svc = makeSvc(repo, {
      findByUserId: jest.fn().mockResolvedValue({
        id: "p9",
        userId: "u-prod",
        canSearchTalent: false,
        verified: false,
      }),
    });
    await expect(
      svc.getPublicView("t1", PRODUCER_VIEWER),
    ).rejects.toBeInstanceOf(ProducerNotVerifiedError);
  });

  it("lets an unapproved producer review a talent who applied to them", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(baseProfile());
    repo.hasApplicationToProducer.mockResolvedValue(true);
    const svc = makeSvc(
      repo,
      producerStub({ id: "p9", userId: "u-prod", canSearchTalent: false }),
    );
    const view = await svc.getPublicView("t1", PRODUCER_VIEWER);
    expect(view.id).toBe("t1");
  });

  it("lets an approved producer through without the applicant lookup", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(baseProfile());
    const svc = makeSvc(
      repo,
      producerStub({ id: "p9", userId: "u-prod", canSearchTalent: true }),
    );
    await expect(
      svc.getPublicView("t1", PRODUCER_VIEWER),
    ).resolves.toMatchObject({ id: "t1" });
    expect(repo.hasApplicationToProducer).not.toHaveBeenCalled();
  });

  // Round 4 (owner testing, 2026-12-17): "This profile doesn't exist or was
  // removed." for an applicant. The visibility matrix (docs/mvp-plan.md)
  // shows an APPLICATIONS_ONLY talent to the producer whose role they
  // applied to, and any talent to a producer holding an accepted booking;
  // the single-profile read refused every non-PUBLIC profile instead.
  describe("visibility for a related producer", () => {
    const SEARCHING = { id: "p9", userId: "u-prod", canSearchTalent: true };

    it("shows an APPLICATIONS_ONLY talent to a producer they applied to", async () => {
      const repo = makeRepo();
      repo.findById.mockResolvedValue(
        baseProfile({ visibility: "APPLICATIONS_ONLY" }),
      );
      repo.hasLiveApplicationToProducer.mockResolvedValue(true);
      const view = await makeSvc(repo, producerStub(SEARCHING)).getPublicView(
        "t1",
        PRODUCER_VIEWER,
      );
      expect(view.id).toBe("t1");
      expect(repo.hasLiveApplicationToProducer).toHaveBeenCalledWith(
        "t1",
        "p9",
      );
    });

    it("shows it to a search-locked producer they applied to as well", async () => {
      const repo = makeRepo();
      repo.findById.mockResolvedValue(
        baseProfile({ visibility: "APPLICATIONS_ONLY" }),
      );
      repo.hasLiveApplicationToProducer.mockResolvedValue(true);
      repo.hasApplicationToProducer.mockResolvedValue(true);
      const view = await makeSvc(
        repo,
        producerStub({ ...SEARCHING, canSearchTalent: false }),
      ).getPublicView("t1", PRODUCER_VIEWER);
      expect(view.id).toBe("t1");
    });

    it("answers TALENT_PROFILE_UNAVAILABLE for an APPLICATIONS_ONLY talent with no live application", async () => {
      // Search unlocked, but no relation: open search excludes them too.
      const repo = makeRepo();
      repo.findById.mockResolvedValue(
        baseProfile({ visibility: "APPLICATIONS_ONLY" }),
      );
      // Applied once and withdrew: the opt-in went with the application.
      repo.hasApplicationToProducer.mockResolvedValue(true);
      await expect(
        makeSvc(repo, producerStub(SEARCHING)).getPublicView(
          "t1",
          PRODUCER_VIEWER,
        ),
      ).rejects.toBeInstanceOf(TalentProfileUnavailableError);
    });

    it("shows a HIDDEN talent to a producer holding an accepted booking, contact included", async () => {
      const repo = makeRepo();
      repo.findById.mockResolvedValue(
        baseProfile({
          visibility: "HIDDEN",
          socialLinks: [
            { platform: "INSTAGRAM", url: "https://instagram.com/layla" },
          ],
        } as Partial<TalentProfile>),
      );
      repo.hasAcceptedBookingWithProducer.mockResolvedValue(true);
      const view = await makeSvc(repo, producerStub(SEARCHING)).getPublicView(
        "t1",
        PRODUCER_VIEWER,
      );
      expect(view.id).toBe("t1");
      expect(view.socialLinks).toHaveLength(1);
    });

    it("shows a talent who went HIDDEN after applying to that producer, contact still masked", async () => {
      const repo = makeRepo();
      repo.findById.mockResolvedValue(
        baseProfile({
          visibility: "HIDDEN",
          socialLinks: [
            { platform: "INSTAGRAM", url: "https://instagram.com/layla" },
          ],
        } as Partial<TalentProfile>),
      );
      repo.hasLiveApplicationToProducer.mockResolvedValue(true);
      repo.hasApplicationToProducer.mockResolvedValue(true);
      const view = await makeSvc(repo, producerStub(SEARCHING)).getPublicView(
        "t1",
        PRODUCER_VIEWER,
      );
      expect(view.id).toBe("t1");
      expect(view.socialLinks).toEqual([]);
    });

    it("answers TALENT_PROFILE_UNAVAILABLE for a HIDDEN talent with no live application or booking", async () => {
      const repo = makeRepo();
      repo.findById.mockResolvedValue(baseProfile({ visibility: "HIDDEN" }));
      repo.hasApplicationToProducer.mockResolvedValue(true);
      await expect(
        makeSvc(repo, producerStub(SEARCHING)).getPublicView(
          "t1",
          PRODUCER_VIEWER,
        ),
      ).rejects.toMatchObject({
        code: "TALENT_PROFILE_UNAVAILABLE",
        status: 404,
      });
    });

    it("never lifts a block, a moderation hide or the minor gate, and never says which", async () => {
      const cases: Partial<TalentProfile>[] = [
        { visibility: "APPLICATIONS_ONLY", blockedProducers: ["p9"] },
        { visibility: "APPLICATIONS_ONLY", hiddenAt: new Date() },
        {
          visibility: "APPLICATIONS_ONLY",
          isMinor: true,
          guardianConsentStatus: "PENDING",
        },
        { visibility: "PUBLIC", blockedProducers: ["p9"] },
        { visibility: "HIDDEN", blockedProducers: ["p9"] },
      ];
      const errors: unknown[] = [];
      for (const overrides of cases) {
        const repo = makeRepo();
        repo.findById.mockResolvedValue(baseProfile(overrides));
        repo.hasLiveApplicationToProducer.mockResolvedValue(true);
        repo.hasApplicationToProducer.mockResolvedValue(true);
        repo.hasAcceptedBookingWithProducer.mockResolvedValue(true);
        const error = await makeSvc(repo, producerStub(SEARCHING))
          .getPublicView("t1", PRODUCER_VIEWER)
          .then(
            () => null,
            (e: unknown) => e,
          );
        expect(error).toBeInstanceOf(TalentProfileUnavailableError);
        errors.push(error);
      }
      // One code and one message for every cause: a block reads exactly
      // like a moderation hide.
      const shapes = errors.map((e) => {
        const err = e as TalentProfileUnavailableError;
        return `${err.status} ${err.code} ${err.message}`;
      });
      expect(new Set(shapes).size).toBe(1);
    });

    it("answers NOT_FOUND for a deleted talent, whatever the relation", async () => {
      const repo = makeRepo();
      repo.findById.mockResolvedValue(
        baseProfile({ visibility: "PUBLIC", deletedAt: new Date() }),
      );
      repo.hasLiveApplicationToProducer.mockResolvedValue(true);
      repo.hasAcceptedBookingWithProducer.mockResolvedValue(true);
      const error = await makeSvc(repo, producerStub(SEARCHING))
        .getPublicView("t1", PRODUCER_VIEWER)
        .then(
          () => null,
          (e: unknown) => e,
        );
      expect(error).toBeInstanceOf(NotFoundError);
    });

    it("answers TALENT_PROFILE_UNAVAILABLE, not the search lock, to a producer account with no profile on a non-PUBLIC talent", async () => {
      const repo = makeRepo();
      repo.findById.mockResolvedValue(
        baseProfile({ visibility: "APPLICATIONS_ONLY" }),
      );
      await expect(
        makeSvc(repo, producerStub(null)).getPublicView("t1", PRODUCER_VIEWER),
      ).rejects.toBeInstanceOf(TalentProfileUnavailableError);
    });

    it("answers plain NOT_FOUND on a share-slug read a producer may not see", async () => {
      // A slug comes from the name and can be guessed: no existence oracle.
      for (const overrides of [
        { visibility: "PUBLIC", blockedProducers: ["p9"] },
        { visibility: "HIDDEN" },
        { visibility: "PUBLIC", hiddenAt: new Date() },
      ] as Partial<TalentProfile>[]) {
        const repo = makeRepo();
        repo.findBySlug.mockResolvedValue(baseProfile(overrides));
        const error = await makeSvc(repo, producerStub(SEARCHING))
          .getPublicViewBySlug("layla", PRODUCER_VIEWER)
          .then(
            () => null,
            (e: unknown) => e,
          );
        expect(error).toBeInstanceOf(NotFoundError);
      }
    });

    it("still shows a non-PUBLIC talent to nobody else (talent, anonymous, admin)", async () => {
      for (const viewer of [
        { userId: "u-other", role: "TALENT" as const },
        { userId: "u-admin", role: "ADMIN" as const },
        undefined,
      ]) {
        const repo = makeRepo();
        repo.findById.mockResolvedValue(
          baseProfile({ visibility: "APPLICATIONS_ONLY" }),
        );
        repo.hasLiveApplicationToProducer.mockResolvedValue(true);
        await expect(
          makeSvc(repo, producerStub(SEARCHING)).getPublicView("t1", viewer),
        ).rejects.toBeInstanceOf(NotFoundError);
      }
    });
  });

  it("never consults the producer repo for talent or anonymous viewers", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(baseProfile());
    const producer = producerStub(null);
    const svc = makeSvc(repo, producer);
    await svc.getPublicView("t1", { userId: "u-other", role: "TALENT" });
    await svc.getPublicView("t1", undefined);
    expect(producer.findByUserId).not.toHaveBeenCalled();
  });

  // UX phase B3a (app step 4b): Share is offered when the anonymous read
  // would open the profile, without giving the producer the visibility.
  describe("shareable", () => {
    const SEARCHING = { id: "p9", userId: "u-prod", canSearchTalent: true };

    it("is true for a PUBLIC profile a producer opens, and carries no visibility", async () => {
      const repo = makeRepo();
      repo.findById.mockResolvedValue(baseProfile({ visibility: "PUBLIC" }));
      const view = await makeSvc(repo, producerStub(SEARCHING)).getPublicView(
        "t1",
        PRODUCER_VIEWER,
      );
      expect(view.shareable).toBe(true);
      expect(view).not.toHaveProperty("visibility");
    });

    it.each(["VERIFIED_PRODUCERS", "APPLICATIONS_ONLY", "HIDDEN"] as const)(
      "is false for a %s profile a producer may open",
      async (visibility) => {
        const repo = makeRepo();
        repo.findById.mockResolvedValue(baseProfile({ visibility }));
        repo.hasLiveApplicationToProducer.mockResolvedValue(true);
        const view = await makeSvc(repo, producerStub(SEARCHING)).getPublicView(
          "t1",
          PRODUCER_VIEWER,
        );
        expect(view.shareable).toBe(false);
        expect(view).not.toHaveProperty("visibility");
      },
    );

    it("is true on the admin read (it only opens what the public read opens)", async () => {
      const repo = makeRepo();
      repo.findById.mockResolvedValue(baseProfile());
      const view = await makeSvc(repo, producerStub(null)).getPublicView("t1", {
        userId: "u-admin",
        role: "ADMIN",
      });
      expect(view.shareable).toBe(true);
    });

    it("is absent for the owner, other talents and anonymous readers", async () => {
      const repo = makeRepo();
      repo.findById.mockResolvedValue(baseProfile());
      const svc = makeSvc(repo, producerStub(null));
      const owner = await svc.getPublicView("t1", {
        userId: "u1",
        role: "TALENT",
      });
      const other = await svc.getPublicView("t1", {
        userId: "u-other",
        role: "TALENT",
      });
      const anonymous = await svc.getPublicView("t1", undefined);
      for (const view of [owner, other, anonymous]) {
        expect(view).not.toHaveProperty("shareable");
      }
    });
  });
});

// QA 2026-11-02: `/public/talents/:id` and `/talents/:id` without a token
// returned the casting view — weight, social links — so a blocked or
// search-locked producer only had to drop their token. Anonymous and talent
// viewers now get the public subset; social links (off-platform contact)
// reach a producer only once they hold an ACCEPTED booking with the talent.
describe("TalentService.getPublicView — audiences (QA 2026-11-02)", () => {
  const LINKS = [{ platform: "INSTAGRAM", url: "https://instagram.com/layla" }];
  function makeSvc(
    repo: RepoMock,
    producer: {
      id: string;
      userId: string;
      canSearchTalent: boolean;
      verified?: boolean;
      verifiedAt?: Date | null;
      verificationExpiresAt?: Date | null;
    } | null,
  ) {
    return new TalentService(
      repo as unknown as TalentRepository,
      {
        findByUserId: jest.fn().mockResolvedValue(producer),
      } as unknown as ProducerRepository,
      makeEventsStub(),
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
    );
  }
  function profile() {
    return baseProfile({
      weightKg: 60,
      heightCm: 170,
      socialLinks: LINKS,
    } as Partial<TalentProfile>);
  }

  it.each([
    ["an anonymous viewer", undefined],
    ["another talent", { userId: "u-other", role: "TALENT" as const }],
  ])("gives %s the public subset", async (_label, viewer) => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(profile());
    const view = await makeSvc(repo, null).getPublicView("t1", viewer);
    expect(view.weightKg).toBeNull();
    expect(view.socialLinks).toEqual([]);
    expect(view).not.toHaveProperty("bloodType");
    // Casting basics stay.
    expect(view.heightCm).toBe(170);
  });

  it("gives a verified producer the casting view without contact links", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(profile());
    repo.hasAcceptedBookingWithProducer.mockResolvedValue(false);
    const view = await makeSvc(repo, {
      id: "p9",
      userId: "u-prod",
      canSearchTalent: true,
      verified: true,
      verificationExpiresAt: null,
    }).getPublicView("t1", { userId: "u-prod", role: "PRODUCER" });
    expect(view.weightKg).toBe(60);
    expect(view.socialLinks).toEqual([]);
    expect(repo.hasAcceptedBookingWithProducer).toHaveBeenCalledWith(
      "t1",
      "p9",
    );
  });

  // QA 2026-11-02 (N-6): weight is for wardrobe and casting, so only a
  // verified producer gets it (an unverified one reaches a profile only
  // through their own applicants).
  it("keeps weight from an unverified producer", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(profile());
    repo.hasApplicationToProducer.mockResolvedValue(true);
    const view = await makeSvc(repo, {
      id: "p9",
      userId: "u-prod",
      canSearchTalent: false,
      verified: false,
    }).getPublicView("t1", { userId: "u-prod", role: "PRODUCER" });
    expect(view.weightKg).toBeNull();
    expect(view.heightCm).toBe(170);
  });

  // Round 4 set 2: an approval lapses after 12 months; the producer keeps
  // casting its live projects, so weight stays visible to them.
  it("keeps showing weight to a producer whose approval has lapsed", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(profile());
    const view = await makeSvc(repo, {
      id: "p9",
      userId: "u-prod",
      canSearchTalent: true,
      verified: false,
      verifiedAt: new Date("2025-12-01T00:00:00Z"),
    }).getPublicView("t1", { userId: "u-prod", role: "PRODUCER" });
    expect(view.weightKg).not.toBeNull();
  });

  it("reveals social links to a producer holding an ACCEPTED booking", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(profile());
    repo.hasAcceptedBookingWithProducer.mockResolvedValue(true);
    const view = await makeSvc(repo, {
      id: "p9",
      userId: "u-prod",
      canSearchTalent: true,
    }).getPublicView("t1", { userId: "u-prod", role: "PRODUCER" });
    expect(view.socialLinks).toEqual(LINKS);
  });

  it("still gives the owner everything", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(profile());
    const view = await makeSvc(repo, null).getPublicView("t1", {
      userId: "u1",
      role: "TALENT",
    });
    expect(view.weightKg).toBe(60);
    expect(view.socialLinks).toEqual(LINKS);
  });
});

// Talent profile phase (B5): `saved` is the viewing producer's own bookmark.
// The key is present (true or false) on a producer's view and absent from
// every other audience's.
describe("TalentService.getPublicView — saved flag (B5)", () => {
  const PRODUCER = { id: "p9", userId: "u-prod", canSearchTalent: true };
  function makeSvc(repo: RepoMock) {
    return new TalentService(
      repo as unknown as TalentRepository,
      {
        findByUserId: jest
          .fn()
          .mockImplementation((userId: string) =>
            Promise.resolve(userId === PRODUCER.userId ? PRODUCER : null),
          ),
      } as unknown as ProducerRepository,
      makeEventsStub(),
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
    );
  }

  it.each([true, false])(
    "tells a producer whether they saved the talent (%s)",
    async (saved) => {
      const repo = makeRepo();
      repo.findById.mockResolvedValue(baseProfile());
      repo.isSavedByProducer.mockResolvedValue(saved);
      const view = await makeSvc(repo).getPublicView("t1", {
        userId: "u-prod",
        role: "PRODUCER",
      });
      expect(view).toHaveProperty("saved", saved);
      expect(repo.isSavedByProducer).toHaveBeenCalledWith("t1", "p9");
    },
  );

  it("sets it on the share-slug read too", async () => {
    const repo = makeRepo();
    repo.findBySlug.mockResolvedValue(baseProfile());
    repo.isSavedByProducer.mockResolvedValue(true);
    const view = await makeSvc(repo).getPublicViewBySlug("layla-abc123", {
      userId: "u-prod",
      role: "PRODUCER",
    });
    expect(view.saved).toBe(true);
  });

  it.each([
    ["the owner", { userId: "u1", role: "TALENT" as const }],
    ["another talent", { userId: "u-other", role: "TALENT" as const }],
    ["an admin", { userId: "u-admin", role: "ADMIN" as const }],
    ["an anonymous reader", undefined],
  ])("leaves the key out for %s", async (_label, viewer) => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(baseProfile());
    repo.isSavedByProducer.mockResolvedValue(true);
    const view = await makeSvc(repo).getPublicView("t1", viewer);
    expect("saved" in view).toBe(false);
    expect(repo.isSavedByProducer).not.toHaveBeenCalled();
  });

  it("does not look it up for a producer the talent blocked", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(baseProfile({ blockedProducers: ["p9"] }));
    await expect(
      makeSvc(repo).getPublicView("t1", { userId: "u-prod", role: "PRODUCER" }),
    ).rejects.toBeInstanceOf(TalentProfileUnavailableError);
    expect(repo.isSavedByProducer).not.toHaveBeenCalled();
  });

  it("looks it up alongside the gate's own lookups, not after them", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(baseProfile());
    let releaseBooking: (booked: boolean) => void = () => undefined;
    repo.hasAcceptedBookingWithProducer.mockReturnValue(
      new Promise<boolean>((resolve) => {
        releaseBooking = resolve;
      }),
    );
    repo.isSavedByProducer.mockResolvedValue(true);
    const pending = makeSvc(repo).getPublicView("t1", {
      userId: "u-prod",
      role: "PRODUCER",
    });
    await new Promise((r) => setImmediate(r));
    // The booking lookup has not answered yet, and the saved one has started.
    expect(repo.hasAcceptedBookingWithProducer).toHaveBeenCalled();
    expect(repo.isSavedByProducer).toHaveBeenCalledWith("t1", "p9");
    releaseBooking(false);
    await expect(pending).resolves.toHaveProperty("saved", true);
  });

  it("answers the gate's refusal, not the saved lookup's failure, when both go wrong", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(
      baseProfile({ visibility: "APPLICATIONS_ONLY" }),
    );
    repo.isSavedByProducer.mockRejectedValue(new Error("connection lost"));
    await expect(
      makeSvc(repo).getPublicView("t1", { userId: "u-prod", role: "PRODUCER" }),
    ).rejects.toBeInstanceOf(TalentProfileUnavailableError);
  });

  it("surfaces a failed saved lookup once the gate passes", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(baseProfile());
    const boom = new Error("connection lost");
    repo.isSavedByProducer.mockRejectedValue(boom);
    await expect(
      makeSvc(repo).getPublicView("t1", { userId: "u-prod", role: "PRODUCER" }),
    ).rejects.toBe(boom);
  });

  it("skips it with withSaved: false (the credits drilldown's gate) and decides access the same", async () => {
    const repo = makeRepo();
    repo.findById.mockResolvedValue(baseProfile());
    const svc = makeSvc(repo);
    const producer = { userId: "u-prod", role: "PRODUCER" as const };
    const view = await svc.getPublicView("t1", producer, { withSaved: false });
    expect(view).not.toHaveProperty("saved");
    expect(repo.isSavedByProducer).not.toHaveBeenCalled();

    repo.findById.mockResolvedValue(baseProfile({ blockedProducers: ["p9"] }));
    await expect(
      svc.getPublicView("t1", producer, { withSaved: false }),
    ).rejects.toBeInstanceOf(TalentProfileUnavailableError);
  });
});

// QA 2026-11-02: displayName, stage name and self-added credits are public
// text that never went through the contact-detail redaction.
describe("TalentService — redaction of public text (QA 2026-11-02)", () => {
  function svcWith(repo: RepoMock) {
    return new TalentService(
      repo as unknown as TalentRepository,
      makeProducerStub() as unknown as ProducerRepository,
      makeEventsStub(),
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
    );
  }

  it("redacts displayName and stageName on update", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(baseProfile());
    repo.update.mockResolvedValue(baseProfile());
    await svcWith(repo).updateOwn("u1", {
      displayName: "Layla 01012345678",
      stageName: "Layla snap: layla_x",
    });
    expect(repo.update.mock.calls[0][1]).toMatchObject({
      displayName: "Layla [hidden]",
      stageName: "Layla snap: [hidden]",
    });
  });

  it("redacts an external credit's title, client and note", async () => {
    const repo = makeRepo();
    repo.findByUserId.mockResolvedValue(baseProfile());
    repo.createExternalCredit.mockResolvedValue({
      id: "c1",
      talentId: "t1",
      title: "x",
      url: null,
      year: null,
      client: null,
      note: null,
      createdAt: new Date(),
    });
    await svcWith(repo).addExternalCredit("u1", {
      title: "Ad for 01012345678",
      client: "wa.me/201012345678",
      note: "mail me nadia@gmail.com",
    });
    expect(repo.createExternalCredit.mock.calls[0][1]).toMatchObject({
      title: "Ad for [hidden]",
      client: "[hidden]",
      note: "mail me [hidden]",
    });
  });
});

// =============================================================================
// N-07 Blocked accounts — GET /v1/talents/me/blocks.
// =============================================================================
describe("TalentService.listBlockedProducers", () => {
  function producerRow(id: string) {
    return {
      id,
      companyName: `Company ${id}`,
      companyType: "studio",
      logoUrl: null,
      verified: false,
    };
  }

  function makeSvc(repo: RepoMock) {
    return new TalentService(
      repo as unknown as TalentRepository,
      makeProducerStub() as unknown as ProducerRepository,
      makeEventsStub(),
      seedSkillPicks(),
      GuardianMinors.fixed(false),
      { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
    );
  }

  it("lists the caller's blocks newest first", async () => {
    const repo = makeRepo();
    // array_append order: p1 blocked first, p3 last.
    repo.findBlockedProducerIds.mockResolvedValue(["p1", "p2", "p3"]);
    // The database answers in its own order.
    repo.findBlockedProducers.mockResolvedValue([
      producerRow("p2"),
      producerRow("p1"),
      producerRow("p3"),
    ]);
    const result = await makeSvc(repo).listBlockedProducers("u1");
    expect(repo.findBlockedProducerIds).toHaveBeenCalledWith("u1");
    expect(repo.findBlockedProducers).toHaveBeenCalledWith(["p1", "p2", "p3"]);
    expect(result.items.map((i) => i.producerId)).toEqual(["p3", "p2", "p1"]);
    expect(result.items[0]).toEqual({
      producerId: "p3",
      companyName: "Company p3",
      companyType: "studio",
      logoUrl: null,
      verified: false,
    });
  });

  it("skips producers whose account is gone", async () => {
    const repo = makeRepo();
    repo.findBlockedProducerIds.mockResolvedValue(["p1", "gone"]);
    repo.findBlockedProducers.mockResolvedValue([producerRow("p1")]);
    const result = await makeSvc(repo).listBlockedProducers("u1");
    expect(result.items.map((i) => i.producerId)).toEqual(["p1"]);
  });

  it("drops deleted producers before the cap, so they take no slot", async () => {
    const repo = makeRepo();
    // Oldest first; the five newest blocks are deleted accounts.
    const live = Array.from(
      { length: BLOCKED_PRODUCERS_LIST_MAX },
      (_, i) => `p${i}`,
    );
    const gone = Array.from({ length: 5 }, (_, i) => `gone${i}`);
    repo.findBlockedProducerIds.mockResolvedValue([...live, ...gone]);
    repo.findBlockedProducers.mockResolvedValue(live.map(producerRow));
    const result = await makeSvc(repo).listBlockedProducers("u1");
    expect(result.items).toHaveLength(BLOCKED_PRODUCERS_LIST_MAX);
    // The oldest live block is still listed, so it can be undone.
    expect(result.items.at(-1)?.producerId).toBe("p0");
  });

  it("caps the list at BLOCKED_PRODUCERS_LIST_MAX, keeping the newest", async () => {
    const repo = makeRepo();
    const ids = Array.from(
      { length: BLOCKED_PRODUCERS_LIST_MAX + 5 },
      (_, i) => `p${i}`,
    );
    repo.findBlockedProducerIds.mockResolvedValue(ids);
    repo.findBlockedProducers.mockImplementation(async (wanted: string[]) =>
      wanted.map(producerRow),
    );
    const result = await makeSvc(repo).listBlockedProducers("u1");
    expect(result.items).toHaveLength(BLOCKED_PRODUCERS_LIST_MAX);
    expect(result.items[0]?.producerId).toBe(`p${ids.length - 1}`);
  });

  it("answers an empty list without a producer query", async () => {
    const repo = makeRepo();
    repo.findBlockedProducerIds.mockResolvedValue([]);
    await expect(makeSvc(repo).listBlockedProducers("u1")).resolves.toEqual({
      items: [],
    });
    expect(repo.findBlockedProducers).not.toHaveBeenCalled();
  });

  it("throws NotFound when the caller has no talent profile", async () => {
    const repo = makeRepo();
    repo.findBlockedProducerIds.mockResolvedValue(null);
    await expect(
      makeSvc(repo).listBlockedProducers("u1"),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});
