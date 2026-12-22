import type { EventEmitter2 } from "@nestjs/event-emitter";

import { TalentSearchQuery } from "@shared";

import { TalentProfileUnavailableError } from "../../common/errors/domain-errors";
import { GuardianMinors } from "../guardian/guardian-minors";
import type { ProducerRepository } from "../producer/producer.repository";
import type { SkillPickValidator } from "../skill-taxonomy/skill-picks";

import { TalentService } from "./talent.service";
import { ProjectTypeTaxonomyService } from "../project-type-taxonomy/project-type-taxonomy.service";
import type { TalentRepository } from "./talent.repository";

// =============================================================================
// UX phase B3a — the service side of the new lists:
//   - a VERIFIED_PRODUCERS talent opens (GET /v1/talents/:id and every
//     feature that uses its gate) for a producer whose verification is live,
//     and for any other producer only through a live application or a
//     booking, as HIDDEN does;
//   - the search passes the producer's verification, the look filters, and
//     each level filter as the stored levels that meet it.
// =============================================================================

const LIVE = { verified: true, verificationExpiresAt: null };
const LAPSED = {
  verified: true,
  verificationExpiresAt: new Date("2020-01-01T00:00:00.000Z"),
};
const NEVER = { verified: false, verificationExpiresAt: null };

function talentRow(visibility: string) {
  return {
    id: "t1",
    userId: "u-talent",
    displayName: "Mona",
    dob: new Date("1995-01-01T00:00:00.000Z"),
    gender: "FEMALE",
    city: "Cairo",
    governorate: "Cairo",
    categories: ["ACTOR"],
    skills: [],
    languages: [],
    dialects: [],
    visibility,
    hideAge: false,
    isMinor: false,
    guardianConsentStatus: null,
    locationPrecision: "CITY",
    blockedProducers: [],
    completeness: 50,
    openToTravel: false,
    deletedAt: null,
    hiddenAt: null,
    lastActiveAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
    mediaAssets: [],
  };
}

function make(
  visibility: string,
  verification: { verified: boolean; verificationExpiresAt: Date | null },
  relation: { applied?: boolean; booked?: boolean } = {},
) {
  const repo = {
    findById: jest.fn().mockResolvedValue(talentRow(visibility)),
    hasAcceptedBookingWithProducer: jest
      .fn()
      .mockResolvedValue(relation.booked ?? false),
    hasLiveApplicationToProducer: jest
      .fn()
      .mockResolvedValue(relation.applied ?? false),
    hasApplicationToProducer: jest
      .fn()
      .mockResolvedValue(relation.applied ?? false),
    isSavedByProducer: jest.fn().mockResolvedValue(false),
    searchPage: jest.fn().mockResolvedValue([]),
  };
  const producers = {
    findByUserId: jest.fn().mockResolvedValue({
      id: "p1",
      userId: "u-prod",
      entityType: "COMPANY",
      verifiedAt: null,
      verifiedEntityType: null,
      canSearchTalent: true,
      ...verification,
    }),
  };
  const svc = new TalentService(
    repo as unknown as TalentRepository,
    producers as unknown as ProducerRepository,
    { emitAsync: jest.fn() } as unknown as EventEmitter2,
    { resolve: jest.fn() } as unknown as SkillPickValidator,
    GuardianMinors.fixed(false),
    { settable: jest.fn() } as unknown as ProjectTypeTaxonomyService,
  );
  return { svc, repo };
}

describe("TalentService — opening a VERIFIED_PRODUCERS profile", () => {
  it("opens it to a producer whose verification is live", async () => {
    const { svc } = make("VERIFIED_PRODUCERS", LIVE);
    await expect(
      svc.assertProducerMayViewById("t1", "u-prod"),
    ).resolves.toMatchObject({ id: "t1" });
  });

  it.each([
    ["lapsed", LAPSED],
    ["never given", NEVER],
  ])(
    "refuses it to a producer whose verification is %s",
    async (_, verification) => {
      const { svc } = make("VERIFIED_PRODUCERS", verification);
      await expect(
        svc.assertProducerMayViewById("t1", "u-prod"),
      ).rejects.toBeInstanceOf(TalentProfileUnavailableError);
    },
  );

  it.each([
    ["a live application", { applied: true }],
    ["a booking", { booked: true }],
  ])("opens it to an unverified producer through %s", async (_, relation) => {
    const { svc } = make("VERIFIED_PRODUCERS", NEVER, relation);
    await expect(
      svc.assertProducerMayViewById("t1", "u-prod"),
    ).resolves.toMatchObject({ id: "t1" });
  });

  it("still opens PUBLIC to everyone and HIDDEN to no verified stranger", async () => {
    await expect(
      make("PUBLIC", NEVER).svc.assertProducerMayViewById("t1", "u-prod"),
    ).resolves.toMatchObject({ id: "t1" });
    await expect(
      make("HIDDEN", LIVE).svc.assertProducerMayViewById("t1", "u-prod"),
    ).rejects.toBeInstanceOf(TalentProfileUnavailableError);
  });

  it("reads a legacy APPLICATIONS_ONLY row as HIDDEN", async () => {
    await expect(
      make("APPLICATIONS_ONLY", LIVE).svc.assertProducerMayViewById(
        "t1",
        "u-prod",
      ),
    ).rejects.toBeInstanceOf(TalentProfileUnavailableError);
    await expect(
      make("APPLICATIONS_ONLY", NEVER, {
        applied: true,
      }).svc.assertProducerMayViewById("t1", "u-prod"),
    ).resolves.toMatchObject({ id: "t1" });
  });
});

describe("TalentService.search — UX phase B3a filters", () => {
  it.each([
    ["live", LIVE, true],
    ["lapsed", LAPSED, false],
    ["never given", NEVER, false],
  ])(
    "passes a %s verification to the repository",
    async (_, verification, producerVerified) => {
      const { svc, repo } = make("PUBLIC", verification);
      await svc.search("u-prod", TalentSearchQuery.parse({}));
      expect(repo.searchPage.mock.calls[0][0]).toMatchObject({
        producerVerified,
      });
    },
  );

  // UX phase B3a: the gender filter goes as sent; the repository widens it
  // (talentGendersFound).
  it("passes the look filters and no level filter by default", async () => {
    const { svc, repo } = make("PUBLIC", LIVE);
    await svc.search(
      "u-prod",
      TalentSearchQuery.parse({
        eyeColor: "BLACK",
        hairColor: "BALD",
        build: "SLIM",
        clothingSize: "S",
        gender: "OTHER",
      }),
    );
    // Talent search phase: hairColor and build are lists (any of them).
    expect(repo.searchPage.mock.calls[0][0]).toMatchObject({
      eyeColor: "BLACK",
      hairColors: ["BALD"],
      builds: ["SLIM"],
      clothingSize: "S",
      gender: "OTHER",
      skillLevels: [],
    });
  });

  it("passes each level filter as the stored levels that meet it, legacy included", async () => {
    const { svc, repo } = make("PUBLIC", LIVE);
    await svc.search(
      "u-prod",
      TalentSearchQuery.parse({
        languageLevel: "بطلاقة",
        experienceLevel: "خبرة متوسطة",
        licenceLevel: "معايا رخصة",
      }),
    );
    expect(repo.searchPage.mock.calls[0][0].skillLevels).toEqual([
      ["بطلاقة", "لغة أم"],
      ["خبرة متوسطة", "متقدم", "احترافي"],
      ["معايا رخصة", "محترف"],
    ]);
  });
});
