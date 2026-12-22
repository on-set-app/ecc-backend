import { EventEmitter2 } from "@nestjs/event-emitter";
import type {
  Booking,
  ProducerProfile,
  Project,
  Role,
  TalentProfile,
} from "@prisma/client";

import { BookingView as BookingViewSchema } from "@shared";

import {
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../../common/errors/app-error";
import {
  BookingActiveConflictError,
  BookingAttestationExistsError,
  BookingAttestationNotAllowedError,
  BookingInvalidTransitionError,
  BookingApplicationNotBookableError,
  BookingClosedError,
  BookingRoleFullError,
  RoleNotOpenError,
} from "../../common/errors/domain-errors";
import { fakeProjectAccess } from "../../../test/helpers/project-access";
import type { ProducerRepository } from "../producer/producer.repository";
import type { TalentRepository } from "../talent/talent.repository";
import { GuardianMinors } from "../guardian/guardian-minors";

import {
  hasReplyByPassed,
  toBookingView,
  type BookingWithEmbeds,
} from "./booking.mapper";
import type { BookingRepository } from "./booking.repository";
import { BookingService, checkReplyBy } from "./booking.service";

// =============================================================================
// BookingService spec — covers every transition in the state machine, every
// ownership guard, and verifies the pay-snapshot + event-emission contract.
//
// Coverage matrix:
//   issue()      ownership · source-status · role-open · pay-snapshot ·
//                duplicate-active · event emission
//   accept()     ownership · source-status · application status flip · event
//   decline()    ownership · source-status · counter increment · event
//   cancel()     ownership · source-status · application revert · counter · event
//   complete()   ownership · source-status · event
//   list*()      folder→status mapping · cursor pagination · ownership 404
//
// Pattern mirrors ApplicationService spec — synchronous mocks, jest.fn for
// every repo call, EventEmitter2 captured via spy.
// =============================================================================

function makeBookingRepo() {
  return {
    findById: jest.fn(),
    findApplicationForIssue: jest.fn(),
    findActiveByRoleAndTalent: jest.fn(),
    listForTalent: jest.fn(),
    listForProducer: jest.fn(),
    issueInTransaction: jest.fn(),
    acceptInTransaction: jest.fn(),
    declineInTransaction: jest.fn(),
    cancelInTransaction: jest.fn(),
    completeInTransaction: jest.fn(),
    findEligibleForAutoComplete: jest.fn(),
    findLatestForApplication: jest.fn(),
    attestPaymentInTransaction: jest.fn(),
    // UX phase B3b.
    findProducerPhones: jest.fn().mockResolvedValue(new Map()),
    // UX phase B8.
    stampTalentSideInTransaction: jest.fn(),
  };
}

function makeTalentRepo(
  profile: Partial<TalentProfile> | null = {
    id: "t1",
    userId: "u-talent",
  } as TalentProfile,
) {
  return {
    findByUserId: jest.fn().mockResolvedValue(profile),
    findById: jest.fn().mockResolvedValue(profile),
    create: jest.fn(),
    update: jest.fn(),
    search: jest.fn(),
  };
}

function makeProducerRepo(
  profile: Partial<ProducerProfile> | null = {
    id: "p1",
    userId: "u-prod",
  } as ProducerProfile,
) {
  return {
    findByUserId: jest.fn().mockResolvedValue(profile),
    findById: jest.fn().mockResolvedValue(profile),
    create: jest.fn(),
    update: jest.fn(),
  };
}

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    hiddenAt: null,
    hiddenReason: null,
    hiddenBy: null,
    approvedSnapshot: null,
    id: "proj1",
    producerId: "p1",
    firstPublishedAt: null,
    submittedAt: null,
    title: "Cairo Nights",
    type: "FILM",
    typeKey: "FILM",
    description: "desc",
    shootStart: null,
    shootEnd: null,
    shootMode: "RANGE",
    shootDays: [],
    lat: null,
    lng: null,
    city: "Cairo",
    governorate: "Cairo",
    status: "PUBLISHED",
    moderatedAt: null,
    moderatedBy: null,
    rejectionReason: null,
    rolesFrozen: false,
    closedAt: null,
    archivedAt: null,
    applyDeadline: null,
    coverUrl: null,
    addressLine: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
    ...overrides,
  };
}

function makeRole(overrides: Partial<Role> = {}): Role & { project: Project } {
  return {
    id: "r1",
    projectId: "proj1",
    title: "Lead actor",
    headcount: 1,
    gender: null,
    ageMin: 25,
    ageMax: 40,
    heightMinCm: null,
    heightMaxCm: null,
    weightMinKg: null,
    weightMaxKg: null,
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
    category: "ACTOR",
    categories: ["ACTOR"],
    preferredSkills: [],
    ageGroup: null,
    requiredSkills: [],
    dialects: [],
    payStatus: "PAID",
    payAmountEgp: 50000,
    description: "role desc",
    closedAt: null,
    autoClosedAt: null,
    createdAt: new Date(),
    project: makeProject(),
    ...overrides,
  };
}

function makeTalent(overrides: Partial<TalentProfile> = {}): TalentProfile & {
  mediaAssets: never[];
} {
  return {
    hiddenAt: null,
    hiddenReason: null,
    hiddenBy: null,
    id: "t1",
    userId: "u-talent",
    displayName: "Mario Talent",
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
    availabilityStatus: "OPEN",
    busyUntil: null,
    availableFrom: null,
    travelGovernorates: [],
    build: null,
    sectionsSavedAt: {},
    readyTabs: [],
    voiceActingBackFlaggedAt: null,
    gender: "MALE",
    dob: new Date("1995-01-01"),
    city: "Cairo",
    governorate: "Cairo",
    heightCm: 180,
    languages: ["ar"],
    dialects: ["EGYPTIAN"],
    skills: [],
    skillsDetailed: [],
    openToTravel: false,
    completeness: 80,
    lastActiveAt: new Date(),
    visibility: "PUBLIC",
    hideAge: false,
    locationPrecision: "CITY",
    blockedProducers: [],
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
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
    // Sprint 8: rating cache columns
    ratingAvg: null,
    ratingCount: 0,
    ratingRecommendPct: null,
    // ON-SET Phase 6: government-ID verification timestamp.
    idVerifiedAt: null,
    foundingTalentAt: null,
    mediaAssets: [],
    ...overrides,
  };
}

function makeProducer(
  overrides: Partial<ProducerProfile> = {},
): ProducerProfile {
  return {
    hiddenAt: null,
    hiddenReason: null,
    hiddenBy: null,
    id: "p1",
    userId: "u-prod",
    companyName: "Mizan Studios",
    companyType: "studio",
    entityType: "COMPANY",
    verifiedAt: null,
    verificationExpiresAt: null,
    verifiedEntityType: null,
    verificationReminder30SentAt: null,
    verificationReminder7SentAt: null,
    city: "Cairo",
    governorate: "Cairo",
    website: null,
    logoUrl: null,
    foundedYear: null,
    verified: true,
    firstProjectApprovedAt: new Date(),
    canSearchTalent: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
    // Sprint 8: rating cache columns
    ratingAvg: null,
    ratingCount: 0,
    // ON-SET Phase 6: paid-on-time attestation cache
    paidOnTimeCount: 0,
    paidAttestationCount: 0,
    // Round 4 set 3: account type and sign-up extras.
    accountGroup: "PRODUCTION_COMPANY",
    accountTypeKey: "MEDIA_PRODUCTION_HOUSE",
    contactName: null,
    jobTitle: null,
    about: null,
    socialLinks: [],
    country: "EG",
    portfolioLinks: [],
    ...overrides,
  };
}

/** The talent/producer pair of makeBookingRow(), as the repository gets it. */
const PAIR = { talentId: "t1", producerId: "p1" };

function makeBookingRow(
  overrides: Partial<BookingWithEmbeds> = {},
): BookingWithEmbeds {
  return {
    id: "b1",
    applicationId: "a1",
    roleId: "r1",
    talentId: "t1",
    producerId: "p1",
    status: "ISSUED",
    agreedPayStatus: "PAID",
    agreedPayAmountEgp: 50000,
    note: null,
    cancellationReason: null,
    cancelReasonCode: null,
    declineReason: null,
    issuedAt: new Date("2026-01-01"),
    acceptedAt: null,
    declinedAt: null,
    cancelledAt: null,
    completedAt: null,
    // ON-SET Phase 6: unanswered paid-on-time attestation.
    paidOnTime: null,
    paidOnTimeAt: null,
    // UX phase B8: none set.
    replyBy: null,
    usageTerms: null,
    talentAttendanceConfirmedAt: null,
    talentCompletedAt: null,
    shootReminderSentAt: null,
    shootDayNotifiedAt: null,
    ratingReminderSentAt: null,
    role: makeRole(),
    talent: makeTalent(),
    producer: makeProducer(),
    ...overrides,
  };
}

function makeService(
  overrides: {
    bookings?: ReturnType<typeof makeBookingRepo>;
    talents?: ReturnType<typeof makeTalentRepo>;
    producers?: ReturnType<typeof makeProducerRepo>;
    events?: { emitAsync: jest.Mock };
    access?: ReturnType<typeof fakeProjectAccess>["access"];
    guardianMinors?: boolean;
  } = {},
) {
  const bookings = overrides.bookings ?? makeBookingRepo();
  const talents = overrides.talents ?? makeTalentRepo();
  const producers = overrides.producers ?? makeProducerRepo();
  const events = overrides.events ?? { emitAsync: jest.fn() };
  const service = new BookingService(
    bookings as unknown as BookingRepository,
    talents as unknown as TalentRepository,
    producers as unknown as ProducerRepository,
    events as unknown as EventEmitter2,
    overrides.access ?? fakeProjectAccess().access,
    GuardianMinors.fixed(overrides.guardianMinors ?? false),
  );
  return { service, bookings, talents, producers, events };
}

// =============================================================================
// issue()
// =============================================================================

describe("BookingService.issue", () => {
  function preflight(
    overrides: Partial<{
      status: string;
      role: {
        closedAt: Date | null;
        payStatus: string;
        payAmountEgp: number | null;
        project: { status: string; producerId: string };
      };
    }> = {},
  ) {
    return {
      id: "a1",
      status: "SHORTLISTED",
      roleId: "r1",
      talentId: "t1",
      talent: { blockedProducers: [] as string[] },
      role: {
        id: "r1",
        closedAt: null,
        payStatus: "PAID",
        payAmountEgp: 50000,
        project: { id: "proj1", status: "PUBLISHED", producerId: "p1" },
        ...(overrides.role ?? {}),
      },
      ...overrides,
    };
  }

  it("throws ForbiddenError when actor is not a producer", async () => {
    const { service } = makeService({ producers: makeProducerRepo(null) });
    await expect(
      service.issue("u-not-prod", "a1", { note: "ok" }),
    ).rejects.toThrow(ForbiddenError);
  });

  it("throws NotFoundError when application does not exist", async () => {
    const bookings = makeBookingRepo();
    bookings.findApplicationForIssue.mockResolvedValueOnce(null);
    const { service } = makeService({ bookings });
    await expect(service.issue("u-prod", "missing", {})).rejects.toThrow(
      NotFoundError,
    );
  });

  it("returns 404 (not 403) when producer does not own the application", async () => {
    const bookings = makeBookingRepo();
    bookings.findApplicationForIssue.mockResolvedValueOnce(
      preflight({
        role: {
          closedAt: null,
          payStatus: "PAID",
          payAmountEgp: 50000,
          project: { status: "PUBLISHED", producerId: "p-other" },
        },
      }),
    );
    const { service } = makeService({ bookings });
    await expect(service.issue("u-prod", "a1", {})).rejects.toThrow(
      NotFoundError,
    );
  });

  it("blocks issuing from a SUBMITTED application — must shortlist first", async () => {
    const bookings = makeBookingRepo();
    bookings.findApplicationForIssue.mockResolvedValueOnce(
      preflight({ status: "SUBMITTED" }),
    );
    const { service } = makeService({ bookings });
    await expect(service.issue("u-prod", "a1", {})).rejects.toThrow(
      BookingApplicationNotBookableError,
    );
  });

  it("blocks issuing on a closed role", async () => {
    const bookings = makeBookingRepo();
    bookings.findApplicationForIssue.mockResolvedValueOnce(
      preflight({
        role: {
          closedAt: new Date(),
          payStatus: "PAID",
          payAmountEgp: 50000,
          project: { status: "PUBLISHED", producerId: "p1" },
        },
      }),
    );
    const { service } = makeService({ bookings });
    await expect(service.issue("u-prod", "a1", {})).rejects.toThrow(
      RoleNotOpenError,
    );
  });

  it("blocks issuing on a non-PUBLISHED project", async () => {
    const bookings = makeBookingRepo();
    bookings.findApplicationForIssue.mockResolvedValueOnce(
      preflight({
        role: {
          closedAt: null,
          payStatus: "PAID",
          payAmountEgp: 50000,
          project: { status: "DRAFT", producerId: "p1" },
        },
      }),
    );
    const { service } = makeService({ bookings });
    await expect(service.issue("u-prod", "a1", {})).rejects.toThrow(
      RoleNotOpenError,
    );
  });

  it("throws BookingActiveConflictError when an ISSUED booking already exists", async () => {
    const bookings = makeBookingRepo();
    bookings.findApplicationForIssue.mockResolvedValueOnce(preflight());
    bookings.findActiveByRoleAndTalent.mockResolvedValueOnce({
      id: "b-existing",
      status: "ISSUED",
    });
    const { service } = makeService({ bookings });
    await expect(service.issue("u-prod", "a1", {})).rejects.toThrow(
      BookingActiveConflictError,
    );
  });

  it("snapshots pay terms from the role at issue time", async () => {
    const bookings = makeBookingRepo();
    bookings.findApplicationForIssue.mockResolvedValueOnce(
      preflight({
        role: {
          closedAt: null,
          payStatus: "PAID",
          payAmountEgp: 75000,
          project: { status: "PUBLISHED", producerId: "p1" },
        },
      }),
    );
    bookings.findActiveByRoleAndTalent.mockResolvedValueOnce(null);
    bookings.issueInTransaction.mockResolvedValueOnce(
      makeBookingRow({ agreedPayStatus: "PAID", agreedPayAmountEgp: 75000 }),
    );
    const { service } = makeService({ bookings });
    const result = await service.issue("u-prod", "a1", { note: "shoot 5/4" });
    expect(result.agreedPayStatus).toBe("PAID");
    expect(result.agreedPayAmountEgp).toBe(75000);
    // Verify the snapshot was passed to the repository, not derived later
    expect(bookings.issueInTransaction).toHaveBeenCalledWith(
      "a1",
      expect.objectContaining({
        agreedPayStatus: "PAID",
        agreedPayAmountEgp: 75000,
        note: "shoot 5/4",
      }),
      PAIR,
      { userId: "u-prod", items: [] },
    );
  });

  // UX phase B5: the send-offer tick goes to the same transaction.
  it("hands the send-offer tick to the issue transaction", async () => {
    const bookings = makeBookingRepo();
    bookings.findApplicationForIssue.mockResolvedValueOnce(preflight());
    bookings.findActiveByRoleAndTalent.mockResolvedValueOnce(null);
    bookings.issueInTransaction.mockResolvedValueOnce(makeBookingRow());
    const { service } = makeService({ bookings });
    const consents = [
      { kind: "OFFER_NO_PAYMENTS_OR_CONTRACTS", version: "2026-12-21" },
    ] as const;

    await service.issue("u-prod", "a1", { consents: [...consents] });

    expect(bookings.issueInTransaction).toHaveBeenCalledWith(
      "a1",
      expect.anything(),
      PAIR,
      { userId: "u-prod", items: consents },
    );
  });

  it("redacts contact details from the offer note (Q1.3, QA P-35)", async () => {
    const bookings = makeBookingRepo();
    bookings.findApplicationForIssue.mockResolvedValueOnce(preflight());
    bookings.findActiveByRoleAndTalent.mockResolvedValueOnce(null);
    bookings.issueInTransaction.mockResolvedValueOnce(makeBookingRow());
    const { service } = makeService({ bookings });
    await service.issue("u-prod", "a1", {
      note: "4 shoot days in Aswan from 18 Nov. Call me on 01011122233.",
    });
    expect(bookings.issueInTransaction).toHaveBeenCalledWith(
      "a1",
      expect.objectContaining({
        note: "4 shoot days in Aswan from 18 Nov. Call me on [hidden].",
      }),
      PAIR,
      { userId: "u-prod", items: [] },
    );
  });

  it("emits booking.issued with the talent as recipient", async () => {
    const bookings = makeBookingRepo();
    bookings.findApplicationForIssue.mockResolvedValueOnce(preflight());
    bookings.findActiveByRoleAndTalent.mockResolvedValueOnce(null);
    bookings.issueInTransaction.mockResolvedValueOnce(makeBookingRow());
    const events = { emitAsync: jest.fn() };
    const talents = makeTalentRepo({
      id: "t1",
      userId: "u-talent",
    } as TalentProfile);
    const { service } = makeService({ bookings, events, talents });
    await service.issue("u-prod", "a1", {});
    expect(events.emitAsync).toHaveBeenCalledWith(
      "booking.issued",
      expect.objectContaining({
        bookingId: "b1",
        recipientUserId: "u-talent",
        roleTitle: "Lead actor",
      }),
    );
  });
});

// =============================================================================
// accept()
// =============================================================================

describe("UX phase B7: offers and age groups", () => {
  const ADULT = {
    isMinor: false,
    dob: new Date("1995-01-01T00:00:00Z"),
    guardianSetupAt: null,
    guardianConsentStatus: null,
  };
  const CHILD = {
    isMinor: true,
    dob: new Date("2016-01-01T00:00:00Z"),
    guardianSetupAt: new Date("2026-12-21T00:00:00Z"),
    guardianConsentStatus: "APPROVED",
  };

  function preflightFor(
    talent: Record<string, unknown>,
    ageGroup: "KID" | "ADULT" | null,
    role: Record<string, unknown> = {},
  ) {
    return {
      id: "a1",
      status: "SHORTLISTED",
      roleId: "r1",
      talentId: "t1",
      talent: { blockedProducers: [] as string[], ...talent },
      role: {
        id: "r1",
        closedAt: null,
        payStatus: "PAID",
        payAmountEgp: 50000,
        ageGroup,
        project: { id: "proj1", status: "PUBLISHED", producerId: "p1" },
        ...role,
      },
    };
  }

  // B7 review: a KID role is ageGroup KID with ages that meet the KID rule,
  // on a project whose owner is verified now. The owner here is the acting
  // producer (p1), whose profile the service has just read.
  const LIVE = { verified: true, verificationExpiresAt: null };
  const KID_ROLE = { ageMin: 8, ageMax: 12 };
  const owner = (badge: Record<string, unknown>) =>
    makeProducerRepo({ id: "p1", userId: "u-prod", ...badge } as never);

  async function issueWith(
    talent: Record<string, unknown>,
    ageGroup: "KID" | "ADULT" | null,
    guardianMinors: boolean,
    role: Record<string, unknown> = ageGroup === "KID" && guardianMinors
      ? KID_ROLE
      : {},
    ownerBadge: Record<string, unknown> = LIVE,
  ): Promise<unknown> {
    const bookings = makeBookingRepo();
    bookings.findApplicationForIssue.mockResolvedValueOnce(
      preflightFor(talent, ageGroup, role),
    );
    // Past the age rule, the next check answers: proof the rule let it by.
    bookings.findActiveByRoleAndTalent.mockResolvedValueOnce({
      id: "b-existing",
      status: "ISSUED",
    });
    const producers = owner(ownerBadge);
    const { service } = makeService({ bookings, guardianMinors, producers });
    const result = await service
      .issue("u-prod", "a1", {})
      .catch((e: unknown) => e);
    // The acting producer is the owner: their profile is reused, never
    // looked up again (switch on or off).
    expect(producers.findById).not.toHaveBeenCalled();
    return result;
  }

  it("switch on: a KID role takes a guardian-managed child with approved consent", async () => {
    expect(await issueWith(CHILD, "KID", true)).toBeInstanceOf(
      BookingActiveConflictError,
    );
  });

  it("switch on: across the age groups is BOOKING_NOT_ALLOWED with the reason", async () => {
    expect(await issueWith(ADULT, "KID", true)).toMatchObject({
      code: "BOOKING_NOT_ALLOWED",
      params: { reason: "ROLE_FOR_MINORS" },
    });
    expect(await issueWith(CHILD, null, true)).toMatchObject({
      code: "BOOKING_NOT_ALLOWED",
      params: { reason: "ROLE_FOR_ADULTS" },
    });
  });

  it("switch on: a child whose consent is not approved is TALENT_MINOR_CONSENT_REQUIRED", async () => {
    expect(
      await issueWith(
        { ...CHILD, guardianConsentStatus: "REJECTED" },
        "KID",
        true,
      ),
    ).toMatchObject({ code: "TALENT_MINOR_CONSENT_REQUIRED", status: 403 });
  });

  // B7 review, finding 1: the owner's verification is read at every offer,
  // not only when the role was written.
  describe("B7 review: the project owner verified now", () => {
    const LAPSED = {
      verified: true,
      verificationExpiresAt: new Date(Date.now() - 60_000),
    };
    const NEVER = { verified: false, verificationExpiresAt: null };

    it.each([
      ["lapsed", LAPSED],
      ["never verified", NEVER],
    ])(
      "switch on: an owner %s gets 403 PRODUCER_NOT_VERIFIED on a KID role",
      async (_label, badge) => {
        const error = await issueWith(CHILD, "KID", true, KID_ROLE, badge);
        expect(error).toMatchObject({
          code: "PRODUCER_NOT_VERIFIED",
          status: 403,
          title: "Verify your account to cast guardian-managed minors",
        });
      },
    );

    it("switch on: a team member is told it is the owner's badge", async () => {
      const bookings = makeBookingRepo();
      bookings.findApplicationForIssue.mockResolvedValueOnce(
        preflightFor(CHILD, "KID", KID_ROLE),
      );
      // An editor with OFFER_SEND, verified on their own account; the
      // project's owner (p1) has lapsed.
      const producers = makeProducerRepo({
        id: "p-member",
        userId: "u-prod",
        verified: true,
        verificationExpiresAt: null,
      } as never);
      producers.findById.mockResolvedValue({ id: "p1", ...LAPSED });
      const { service } = makeService({
        bookings,
        guardianMinors: true,
        producers,
        access: fakeProjectAccess({ members: { "proj1:u-prod": "EDITOR" } })
          .access,
      });
      const error = await service
        .issue("u-prod", "a1", {})
        .catch((e: unknown) => e);
      expect(error).toMatchObject({
        code: "PRODUCER_NOT_VERIFIED",
        title:
          "The project owner's account must be verified to cast guardian-managed minors",
      });
      // The owner's badge is read by the owner's id.
      expect(producers.findById).toHaveBeenCalledWith("p1");
    });

    it("switch on: a team member's offer goes through while the owner is verified", async () => {
      const bookings = makeBookingRepo();
      bookings.findApplicationForIssue.mockResolvedValueOnce(
        preflightFor(CHILD, "KID", KID_ROLE),
      );
      bookings.findActiveByRoleAndTalent.mockResolvedValueOnce({
        id: "b-existing",
        status: "ISSUED",
      });
      // The member's own account is not verified: the owner's badge decides.
      const producers = makeProducerRepo({
        id: "p-member",
        userId: "u-prod",
        verified: false,
        verificationExpiresAt: null,
      } as never);
      producers.findById.mockResolvedValue({ id: "p1", ...LIVE });
      const { service } = makeService({
        bookings,
        guardianMinors: true,
        producers,
        access: fakeProjectAccess({ members: { "proj1:u-prod": "EDITOR" } })
          .access,
      });
      expect(
        await service.issue("u-prod", "a1", {}).catch((e: unknown) => e),
      ).toBeInstanceOf(BookingActiveConflictError);
    });

    it("switch on: an owner profile that cannot be read refuses (fails closed)", async () => {
      const bookings = makeBookingRepo();
      bookings.findApplicationForIssue.mockResolvedValueOnce(
        preflightFor(CHILD, "KID", KID_ROLE),
      );
      const producers = makeProducerRepo({
        id: "p-member",
        userId: "u-prod",
        verified: true,
        verificationExpiresAt: null,
      } as never);
      producers.findById.mockResolvedValue(null);
      const { service } = makeService({
        bookings,
        guardianMinors: true,
        producers,
        access: fakeProjectAccess({ members: { "proj1:u-prod": "EDITOR" } })
          .access,
      });
      expect(
        await service.issue("u-prod", "a1", {}).catch((e: unknown) => e),
      ).toMatchObject({ code: "PRODUCER_NOT_VERIFIED" });
    });

    it("switch on: a renewed badge lets the offer through", async () => {
      const renewed = {
        verified: true,
        verificationExpiresAt: new Date(Date.now() + 60_000),
      };
      expect(
        await issueWith(CHILD, "KID", true, KID_ROLE, renewed),
      ).toBeInstanceOf(BookingActiveConflictError);
    });

    it("switch off: the badge is not read; the answers are today's", async () => {
      for (const badge of [LAPSED, NEVER]) {
        expect(
          await issueWith(ADULT, "KID", false, KID_ROLE, badge),
        ).toBeInstanceOf(BookingActiveConflictError);
        expect(
          await issueWith(CHILD, "KID", false, KID_ROLE, badge),
        ).toMatchObject({
          code: "BOOKING_NOT_ALLOWED",
          params: { reason: "ROLE_FOR_ADULTS" },
        });
      }
    });

    it("switch off: a team member's offer reads no owner profile", async () => {
      const bookings = makeBookingRepo();
      bookings.findApplicationForIssue.mockResolvedValueOnce(
        preflightFor(ADULT, "KID", KID_ROLE),
      );
      bookings.findActiveByRoleAndTalent.mockResolvedValueOnce({
        id: "b-existing",
        status: "ISSUED",
      });
      const producers = makeProducerRepo({
        id: "p-member",
        userId: "u-prod",
      } as never);
      const { service } = makeService({
        bookings,
        guardianMinors: false,
        producers,
        access: fakeProjectAccess({ members: { "proj1:u-prod": "EDITOR" } })
          .access,
      });
      expect(
        await service.issue("u-prod", "a1", {}).catch((e: unknown) => e),
      ).toBeInstanceOf(BookingActiveConflictError);
      expect(producers.findById).not.toHaveBeenCalled();
    });
  });

  // B7 review, finding 2: a KID row whose ages break the KID rule is a
  // legacy KID role: with the switch on it takes adults, as with it off.
  it.each([
    ["no ages", null, null],
    ["an adult range", 20, 30],
    ["a mixed range", 10, 25],
  ])(
    "switch on: a legacy KID role (%s) is offered to adults, not to children",
    async (_label, ageMin, ageMax) => {
      // An unverified owner: a legacy KID role never reads the badge.
      const legacy = { ageMin, ageMax };
      const never = { verified: false, verificationExpiresAt: null };
      expect(await issueWith(ADULT, "KID", true, legacy, never)).toBeInstanceOf(
        BookingActiveConflictError,
      );
      expect(await issueWith(CHILD, "KID", true, legacy, never)).toMatchObject({
        code: "BOOKING_NOT_ALLOWED",
        params: { reason: "ROLE_FOR_ADULTS" },
      });
    },
  );

  it("switch off: no offer to a guardian-managed child; everything else as before", async () => {
    expect(await issueWith(CHILD, "KID", false)).toMatchObject({
      code: "BOOKING_NOT_ALLOWED",
      params: { reason: "ROLE_FOR_ADULTS" },
    });
    // An adult on a legacy KID role meets today's checks only.
    expect(await issueWith(ADULT, "KID", false)).toBeInstanceOf(
      BookingActiveConflictError,
    );
  });
});

describe("BookingService.accept", () => {
  it("throws NotFoundError if booking belongs to another talent", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValueOnce(
      makeBookingRow({ talentId: "t-other" }),
    );
    const { service } = makeService({ bookings });
    await expect(service.accept("u-talent", "b1")).rejects.toThrow(
      NotFoundError,
    );
  });

  it("rejects accept on non-ISSUED booking", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValueOnce(
      makeBookingRow({ status: "ACCEPTED", acceptedAt: new Date() }),
    );
    const { service } = makeService({ bookings });
    await expect(service.accept("u-talent", "b1")).rejects.toThrow(
      BookingInvalidTransitionError,
    );
  });

  it("flips Booking → ACCEPTED + Application → BOOKED + emits to producer", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValueOnce(
      makeBookingRow({ status: "ISSUED" }),
    );
    bookings.acceptInTransaction.mockResolvedValueOnce({
      kind: "OK",
      booking: makeBookingRow({ status: "ACCEPTED", acceptedAt: new Date() }),
    });
    const events = { emitAsync: jest.fn() };
    const producers = makeProducerRepo({
      id: "p1",
      userId: "u-prod",
    } as ProducerProfile);
    const { service } = makeService({ bookings, events, producers });
    const result = await service.accept("u-talent", "b1");
    expect(result.status).toBe("ACCEPTED");
    expect(bookings.acceptInTransaction).toHaveBeenCalledWith(
      "b1",
      "a1",
      "r1",
      PAIR,
    );
    expect(events.emitAsync).toHaveBeenCalledWith(
      "booking.accepted",
      expect.objectContaining({ recipientUserId: "u-prod" }),
    );
  });
});

describe("UX phase B7: accepting an offer on a KID role (Mario's pick)", () => {
  const KID = makeRole({ ageGroup: "KID", ageMin: 8, ageMax: 12 });
  const LAPSED = {
    verified: true,
    verificationExpiresAt: new Date(Date.now() - 60_000),
  };
  const REMOVED = { verified: false, verificationExpiresAt: null };

  function acceptWith(opts: {
    guardianMinors: boolean;
    role?: ReturnType<typeof makeRole>;
    /** The badge on the booking's producer, the project owner (p1). */
    badge?: Partial<ProducerProfile>;
    /** Who made the offer, when not the owner (B6 team member). */
    offeredBy?: Partial<ProducerProfile>;
    /** The owner's profile as the producer repository reads it. */
    owner?: Partial<ProducerProfile> | null;
  }) {
    const bookings = makeBookingRepo();
    const producer = opts.offeredBy
      ? makeProducer(opts.offeredBy)
      : makeProducer(opts.badge ?? {});
    bookings.findById.mockResolvedValueOnce(
      makeBookingRow({
        status: "ISSUED",
        role: opts.role ?? KID,
        producer,
        producerId: producer.id,
      }),
    );
    bookings.acceptInTransaction.mockResolvedValueOnce({
      kind: "OK",
      booking: makeBookingRow({ status: "ACCEPTED", acceptedAt: new Date() }),
    });
    const producers = makeProducerRepo(
      opts.owner === undefined
        ? ({ id: "p1", userId: "u-prod" } as ProducerProfile)
        : opts.owner === null
          ? null
          : makeProducer(opts.owner),
    );
    const { service } = makeService({
      bookings,
      producers,
      guardianMinors: opts.guardianMinors,
    });
    return { service, bookings, producers };
  }

  it.each([
    ["lapsed", LAPSED],
    ["removed", REMOVED],
  ])(
    "switch on: an owner whose badge was %s after the offer gets 403 OWNER_NOT_VERIFIED",
    async (_label, badge) => {
      const { service, bookings } = acceptWith({ guardianMinors: true, badge });
      const error = await service.accept("u-talent", "b1").catch((e) => e);
      expect(error).toMatchObject({
        code: "BOOKING_NOT_ALLOWED",
        status: 403,
        params: { reason: "OWNER_NOT_VERIFIED" },
      });
      expect(bookings.acceptInTransaction).not.toHaveBeenCalled();
    },
  );

  it("switch on: an owner verified now lets the offer be accepted, with no extra read", async () => {
    const { service, bookings, producers } = acceptWith({
      guardianMinors: true,
    });
    await expect(service.accept("u-talent", "b1")).resolves.toMatchObject({
      status: "ACCEPTED",
    });
    expect(bookings.acceptInTransaction).toHaveBeenCalled();
    // The booking's producer is the owner: its badge is not read again. The
    // one read is the accepted event's recipient lookup.
    expect(producers.findById).toHaveBeenCalledTimes(1);
  });

  it("switch on: a team member's offer reads the owner's badge (B6)", async () => {
    const lapsedOwner = acceptWith({
      guardianMinors: true,
      offeredBy: { id: "p-member", userId: "u-member" },
      owner: { id: "p1", ...LAPSED },
    });
    await expect(
      lapsedOwner.service.accept("u-talent", "b1"),
    ).rejects.toMatchObject({ params: { reason: "OWNER_NOT_VERIFIED" } });
    expect(lapsedOwner.producers.findById).toHaveBeenCalledWith("p1");

    const liveOwner = acceptWith({
      guardianMinors: true,
      offeredBy: { id: "p-member", userId: "u-member" },
      owner: { id: "p1" },
    });
    await expect(
      liveOwner.service.accept("u-talent", "b1"),
    ).resolves.toMatchObject({ status: "ACCEPTED" });
  });

  it("switch on: an owner that cannot be read fails closed", async () => {
    const { service, bookings } = acceptWith({
      guardianMinors: true,
      offeredBy: { id: "p-member", userId: "u-member" },
      owner: null,
    });
    await expect(service.accept("u-talent", "b1")).rejects.toMatchObject({
      params: { reason: "OWNER_NOT_VERIFIED" },
    });
    expect(bookings.acceptInTransaction).not.toHaveBeenCalled();
  });

  it("switch on: an adult role is accepted whatever the owner's badge", async () => {
    const { service } = acceptWith({
      guardianMinors: true,
      role: makeRole({ ageGroup: "ADULT" }),
      badge: LAPSED,
    });
    await expect(service.accept("u-talent", "b1")).resolves.toMatchObject({
      status: "ACCEPTED",
    });
  });

  it("switch off: an offer already made is accepted as before", async () => {
    const { service, producers } = acceptWith({
      guardianMinors: false,
      offeredBy: { id: "p-member", userId: "u-member" },
      owner: { id: "p1", ...LAPSED },
    });
    await expect(service.accept("u-talent", "b1")).resolves.toMatchObject({
      status: "ACCEPTED",
    });
    // Only the accepted event's recipient lookup; no owner badge read.
    expect(producers.findById).toHaveBeenCalledTimes(1);
  });
});

// =============================================================================
// decline()
// =============================================================================

describe("BookingService.decline", () => {
  it("rejects decline on non-ISSUED booking", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValueOnce(
      makeBookingRow({ status: "CANCELLED" }),
    );
    const { service } = makeService({ bookings });
    await expect(service.decline("u-talent", "b1", {})).rejects.toThrow(
      BookingInvalidTransitionError,
    );
  });

  it("forwards decline reason and emits to producer", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValueOnce(
      makeBookingRow({ status: "ISSUED" }),
    );
    bookings.declineInTransaction.mockResolvedValueOnce(
      makeBookingRow({
        status: "DECLINED",
        declineReason: "schedule conflict",
        declinedAt: new Date(),
      }),
    );
    const events = { emitAsync: jest.fn() };
    const { service } = makeService({ bookings, events });
    const result = await service.decline("u-talent", "b1", {
      reason: "schedule conflict",
    });
    expect(result.declineReason).toBe("schedule conflict");
    expect(bookings.declineInTransaction).toHaveBeenCalledWith(
      "b1",
      "a1",
      "schedule conflict",
      PAIR,
    );
    expect(events.emitAsync).toHaveBeenCalledWith(
      "booking.declined",
      expect.objectContaining({ reason: "schedule conflict" }),
    );
  });
});

// =============================================================================
// cancel()
// =============================================================================

describe("BookingService.cancel", () => {
  it("rejects cancel on terminal-state booking", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValueOnce(
      makeBookingRow({ status: "COMPLETED" }),
    );
    const { service } = makeService({ bookings });
    await expect(service.cancel("u-prod", "b1", {})).rejects.toThrow(
      BookingInvalidTransitionError,
    );
  });

  it("guards the cancel on ISSUED when cancelling an ISSUED booking", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValueOnce(
      makeBookingRow({ status: "ISSUED" }),
    );
    bookings.cancelInTransaction.mockResolvedValueOnce(
      makeBookingRow({ status: "CANCELLED" }),
    );
    const { service } = makeService({ bookings });
    await service.cancel("u-prod", "b1", { reason: "budget" });
    expect(bookings.cancelInTransaction).toHaveBeenCalledWith(
      "b1",
      "a1",
      "ISSUED", // the app is still SHORTLISTED; nothing to revert
      "budget",
      PAIR,
    );
  });

  it("guards the cancel on ACCEPTED (repo reverts BOOKED → SHORTLISTED)", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValueOnce(
      makeBookingRow({ status: "ACCEPTED", acceptedAt: new Date() }),
    );
    bookings.cancelInTransaction.mockResolvedValueOnce(
      makeBookingRow({ status: "CANCELLED" }),
    );
    const { service } = makeService({ bookings });
    await service.cancel("u-prod", "b1", { reason: "gig pulled" });
    expect(bookings.cancelInTransaction).toHaveBeenCalledWith(
      "b1",
      "a1",
      "ACCEPTED", // revert — app was BOOKED, must drop back to SHORTLISTED
      "gig pulled",
      PAIR,
    );
  });

  it("emits booking.cancelled to the talent with the reason", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValueOnce(
      makeBookingRow({ status: "ISSUED" }),
    );
    bookings.cancelInTransaction.mockResolvedValueOnce(
      makeBookingRow({ status: "CANCELLED", cancellationReason: "budget" }),
    );
    const events = { emitAsync: jest.fn() };
    const { service } = makeService({ bookings, events });
    await service.cancel("u-prod", "b1", { reason: "budget" });
    expect(events.emitAsync).toHaveBeenCalledWith(
      "booking.cancelled",
      expect.objectContaining({
        recipientUserId: "u-talent",
        reason: "budget",
      }),
    );
  });
});

// =============================================================================
// complete()
// =============================================================================

describe("BookingService.complete", () => {
  const DAY_MS = 24 * 60 * 60 * 1000;

  it("refuses to complete before the shoot has ended (Q1.4, QA F-14/P-34)", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValueOnce({
      ...makeBookingRow({ status: "ACCEPTED" }),
      role: {
        ...makeRole(),
        project: makeProject({
          shootStart: new Date(Date.now() + 30 * DAY_MS),
          shootEnd: new Date(Date.now() + 34 * DAY_MS),
        }),
      },
    });
    const { service } = makeService({ bookings });
    await expect(service.complete("u-prod", "b1", {})).rejects.toThrow(
      BookingInvalidTransitionError,
    );
    expect(bookings.completeInTransaction).not.toHaveBeenCalled();
  });

  it("falls back to shootStart when the project has no shootEnd", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValueOnce({
      ...makeBookingRow({ status: "ACCEPTED" }),
      role: {
        ...makeRole(),
        project: makeProject({
          shootStart: new Date(Date.now() + 2 * DAY_MS),
          shootEnd: null,
        }),
      },
    });
    const { service } = makeService({ bookings });
    await expect(service.complete("u-prod", "b1", {})).rejects.toThrow(
      BookingInvalidTransitionError,
    );
  });

  it("completes once the shoot end has passed", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValueOnce({
      ...makeBookingRow({ status: "ACCEPTED" }),
      role: {
        ...makeRole(),
        project: makeProject({
          shootStart: new Date(Date.now() - 5 * DAY_MS),
          shootEnd: new Date(Date.now() - 1 * DAY_MS),
        }),
      },
    });
    bookings.completeInTransaction.mockResolvedValueOnce(
      makeBookingRow({ status: "COMPLETED", completedAt: new Date() }),
    );
    const { service } = makeService({ bookings });
    const result = await service.complete("u-prod", "b1", {});
    expect(result.status).toBe("COMPLETED");
  });

  describe("on the last shoot day (shootEnd stored at T00:00Z of that day)", () => {
    afterEach(() => jest.useRealTimers());
    const lastDayBooking = () => ({
      ...makeBookingRow({ status: "ACCEPTED" }),
      role: {
        ...makeRole(),
        project: makeProject({
          shootStart: new Date("2026-01-13T00:00:00.000Z"),
          shootEnd: new Date("2026-01-15T00:00:00.000Z"),
        }),
      },
    });

    it("refuses while the last day is still running in Cairo (UTC+2)", async () => {
      jest.useFakeTimers({ now: new Date("2026-01-15T21:30:00.000Z") });
      const bookings = makeBookingRepo();
      bookings.findById.mockResolvedValueOnce(lastDayBooking());
      const { service } = makeService({ bookings });
      await expect(service.complete("u-prod", "b1", {})).rejects.toThrow(
        BookingInvalidTransitionError,
      );
    });

    it("completes from the start of the next Cairo day", async () => {
      jest.useFakeTimers({ now: new Date("2026-01-15T22:00:00.000Z") });
      const bookings = makeBookingRepo();
      bookings.findById.mockResolvedValueOnce(lastDayBooking());
      bookings.completeInTransaction.mockResolvedValueOnce(
        makeBookingRow({ status: "COMPLETED", completedAt: new Date() }),
      );
      const { service } = makeService({ bookings });
      const result = await service.complete("u-prod", "b1", {});
      expect(result.status).toBe("COMPLETED");
    });
  });

  it("rejects complete on non-ACCEPTED booking", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValueOnce(
      makeBookingRow({ status: "ISSUED" }),
    );
    const { service } = makeService({ bookings });
    await expect(service.complete("u-prod", "b1", {})).rejects.toThrow(
      BookingInvalidTransitionError,
    );
  });

  it("flips ACCEPTED → COMPLETED and emits to talent", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValueOnce(
      makeBookingRow({ status: "ACCEPTED" }),
    );
    bookings.completeInTransaction.mockResolvedValueOnce(
      makeBookingRow({ status: "COMPLETED", completedAt: new Date() }),
    );
    const events = { emitAsync: jest.fn() };
    const { service } = makeService({ bookings, events });
    const result = await service.complete("u-prod", "b1", {});
    expect(result.status).toBe("COMPLETED");
    expect(events.emitAsync).toHaveBeenCalledWith(
      "booking.completed",
      expect.objectContaining({ recipientUserId: "u-talent" }),
    );
  });
});

// =============================================================================
// list*()
// =============================================================================

/** A producer with no team: own bookings only (no member clause). */
const PRODUCER_SCOPE = { producerId: "p1" };

describe("BookingService.listForProducer", () => {
  it('maps "active" folder to ISSUED + ACCEPTED statuses', async () => {
    const bookings = makeBookingRepo();
    bookings.listForProducer.mockResolvedValueOnce([]);
    const { service } = makeService({ bookings });
    await service.listForProducer("u-prod", { folder: "active", limit: 20 });
    expect(bookings.listForProducer).toHaveBeenCalledWith(
      PRODUCER_SCOPE,
      expect.objectContaining({ statuses: ["ISSUED", "ACCEPTED"] }),
    );
  });

  it('maps "cancelled" folder to DECLINED + CANCELLED statuses', async () => {
    const bookings = makeBookingRepo();
    bookings.listForProducer.mockResolvedValueOnce([]);
    const { service } = makeService({ bookings });
    await service.listForProducer("u-prod", {
      folder: "cancelled",
      limit: 20,
    });
    expect(bookings.listForProducer).toHaveBeenCalledWith(
      PRODUCER_SCOPE,
      expect.objectContaining({ statuses: ["DECLINED", "CANCELLED"] }),
    );
  });

  it("returns nextCursor when limit + 1 rows come back from the repo", async () => {
    const bookings = makeBookingRepo();
    bookings.listForProducer.mockResolvedValueOnce([
      makeBookingRow({ id: "b1" }),
      makeBookingRow({ id: "b2" }),
      makeBookingRow({ id: "b3" }),
    ]);
    const { service } = makeService({ bookings });
    const result = await service.listForProducer("u-prod", { limit: 2 });
    expect(result.items).toHaveLength(2);
    expect(result.nextCursor).not.toBeNull();
  });

  it("UX phase B6: adds member projects by id, less talents who blocked the member", async () => {
    const bookings = makeBookingRepo();
    bookings.listForProducer.mockResolvedValueOnce([]);
    const { access } = fakeProjectAccess({
      projects: { proj9: { producerId: "p-owner", userId: "u-owner" } },
      members: { "proj9:u-prod": "VIEWER" },
    });
    const { service } = makeService({ bookings, access });
    await service.listForProducer("u-prod", { limit: 20 });
    expect(bookings.listForProducer).toHaveBeenCalledWith(
      {
        OR: [
          { producerId: "p1" },
          {
            role: { projectId: { in: ["proj9"] } },
            talent: { NOT: { blockedProducers: { has: "p1" } } },
          },
        ],
      },
      expect.anything(),
    );
  });
});

describe("BookingService.listForTalent", () => {
  it("throws ForbiddenError when actor has no talent profile", async () => {
    const { service } = makeService({ talents: makeTalentRepo(null) });
    await expect(
      service.listForTalent("u-noone", { limit: 20 }),
    ).rejects.toThrow(ForbiddenError);
  });

  it("returns empty list with null cursor when no rows", async () => {
    const bookings = makeBookingRepo();
    bookings.listForTalent.mockResolvedValueOnce([]);
    const { service } = makeService({ bookings });
    const result = await service.listForTalent("u-talent", { limit: 20 });
    expect(result.items).toEqual([]);
    expect(result.nextCursor).toBeNull();
  });
});

describe("BookingService.autoCompleteEligibleBookings", () => {
  it("returns zero when there are no eligible bookings", async () => {
    const bookings = makeBookingRepo();
    bookings.findEligibleForAutoComplete.mockResolvedValue([]);
    const { service } = makeService({ bookings });

    const result = await service.autoCompleteEligibleBookings(7);

    expect(result.count).toBe(0);
    expect(result.failed).toBe(0);
    expect(bookings.findEligibleForAutoComplete).toHaveBeenCalledWith(7);
    expect(bookings.completeInTransaction).not.toHaveBeenCalled();
  });

  it("completes each eligible booking and emits BookingCompleted per row", async () => {
    const bookings = makeBookingRepo();
    const row1 = makeBookingRow({ id: "b1", status: "ACCEPTED" });
    const row2 = makeBookingRow({ id: "b2", status: "ACCEPTED" });
    bookings.findEligibleForAutoComplete.mockResolvedValue([row1, row2]);
    bookings.completeInTransaction
      .mockResolvedValueOnce({
        ...row1,
        status: "COMPLETED",
        completedAt: new Date(),
      })
      .mockResolvedValueOnce({
        ...row2,
        status: "COMPLETED",
        completedAt: new Date(),
      });
    const events = { emitAsync: jest.fn() };
    const { service } = makeService({ bookings, events });

    const result = await service.autoCompleteEligibleBookings(7);

    expect(result.count).toBe(2);
    expect(result.failed).toBe(0);
    expect(bookings.completeInTransaction).toHaveBeenCalledTimes(2);
    // Two BookingCompleted events emitted (one per row).
    const completedEmits = events.emitAsync.mock.calls.filter(
      ([event]) => event === "booking.completed",
    );
    expect(completedEmits).toHaveLength(2);
  });

  it("isolates per-booking failures so one bad row does not stall the sweep", async () => {
    const bookings = makeBookingRepo();
    const row1 = makeBookingRow({ id: "b1", status: "ACCEPTED" });
    const row2 = makeBookingRow({ id: "b2", status: "ACCEPTED" });
    const row3 = makeBookingRow({ id: "b3", status: "ACCEPTED" });
    bookings.findEligibleForAutoComplete.mockResolvedValue([row1, row2, row3]);
    bookings.completeInTransaction
      .mockResolvedValueOnce({
        ...row1,
        status: "COMPLETED",
        completedAt: new Date(),
      })
      .mockRejectedValueOnce(new Error("row 2 update failed"))
      .mockResolvedValueOnce({
        ...row3,
        status: "COMPLETED",
        completedAt: new Date(),
      });
    const { service } = makeService({ bookings });

    const result = await service.autoCompleteEligibleBookings(7);

    expect(result.count).toBe(2); // b1 + b3 succeeded
    expect(result.failed).toBe(1); // b2 failed
  });
});

// =============================================================================
// findLatestViewForApplication — MessagingService's only cross-module read
// surface into booking (per ADR-003: services are the contact point).
// =============================================================================

describe("BookingService.findLatestViewForApplication", () => {
  it("returns the newest booking as a view with role preview", async () => {
    const bookings = makeBookingRepo();
    const bookingRowWithRole = makeBookingRow({
      id: "b-latest",
      applicationId: "app-1",
    });
    bookings.findLatestForApplication.mockResolvedValue(bookingRowWithRole);
    const { service } = makeService({ bookings });

    const view = await service.findLatestViewForApplication("app-1");

    expect(bookings.findLatestForApplication).toHaveBeenCalledWith("app-1");
    expect(view?.id).toBe(bookingRowWithRole.id);
    expect(view?.role?.title).toBeDefined();
  });

  it("returns null when the application has no bookings", async () => {
    const bookings = makeBookingRepo();
    bookings.findLatestForApplication.mockResolvedValue(null);
    const { service } = makeService({ bookings });

    await expect(
      service.findLatestViewForApplication("app-1"),
    ).resolves.toBeNull();
  });
});

// =============================================================================
// attestPayment() — ON-SET Phase 6 paid-on-time attestation
// =============================================================================

describe("BookingService.attestPayment", () => {
  function completedPaid(overrides: Partial<Booking> = {}) {
    return makeBookingRow({
      status: "COMPLETED",
      agreedPayStatus: "PAID",
      completedAt: new Date("2026-07-01"),
      ...overrides,
    });
  }

  it("records the answer and returns the updated booking", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValue(completedPaid());
    bookings.attestPaymentInTransaction.mockResolvedValue(
      completedPaid({ paidOnTime: true, paidOnTimeAt: new Date("2026-07-02") }),
    );
    const { service } = makeService({ bookings });

    const view = await service.attestPayment("u-talent", "b1", {
      paidOnTime: true,
    });

    expect(view.paidOnTime).toBe(true);
    expect(bookings.attestPaymentInTransaction).toHaveBeenCalledWith(
      "b1",
      "a1",
      PAIR,
      true,
    );
  });

  it('refuses an unpaid booking — "paid on time" has no meaning there', async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValue(
      completedPaid({ agreedPayStatus: "UNPAID", agreedPayAmountEgp: null }),
    );
    const { service } = makeService({ bookings });

    await expect(
      service.attestPayment("u-talent", "b1", { paidOnTime: false }),
    ).rejects.toBeInstanceOf(BookingAttestationNotAllowedError);
    expect(bookings.attestPaymentInTransaction).not.toHaveBeenCalled();
  });

  it("refuses a booking that has not completed yet", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValue(
      completedPaid({ status: "ACCEPTED", completedAt: null }),
    );
    const { service } = makeService({ bookings });

    await expect(
      service.attestPayment("u-talent", "b1", { paidOnTime: true }),
    ).rejects.toBeInstanceOf(BookingAttestationNotAllowedError);
  });

  it("is write-once — a producer cannot lobby for a revised answer", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValue(completedPaid({ paidOnTime: false }));
    const { service } = makeService({ bookings });

    await expect(
      service.attestPayment("u-talent", "b1", { paidOnTime: true }),
    ).rejects.toBeInstanceOf(BookingAttestationExistsError);
    expect(bookings.attestPaymentInTransaction).not.toHaveBeenCalled();
  });

  it("refuses another talent's booking", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValue(completedPaid({ talentId: "t-other" }));
    const { service } = makeService({ bookings });

    await expect(
      service.attestPayment("u-talent", "b1", { paidOnTime: true }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

// =============================================================================
// ON-SET Phase 8 — the shoot address reveal (D3).
//
// The address rule is a disclosure rule, so the tests that matter are the
// ones asserting it stays CLOSED: an address is where a named person will
// physically be on a known date, and every path that must not emit it is
// worth a test of its own.
// =============================================================================

const ADDRESSED_PROJECT = { addressLine: "12 Zamalek St, Cairo" };

function addressedBooking(status: Booking["status"]): BookingWithEmbeds {
  return {
    ...makeBookingRow({ status }),
    role: { ...makeRole(), project: makeProject(ADDRESSED_PROJECT) },
  };
}

describe("shoot address reveal", () => {
  it("reveals the address to the booked talent once ACCEPTED", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValue(addressedBooking("ACCEPTED"));
    const { service } = makeService({ bookings });

    const view = await service.getOneForTalent("u-t", "b1");

    expect(view.role?.addressLine).toBe("12 Zamalek St, Cairo");
  });

  it("still reveals it after the booking COMPLETES", async () => {
    // They were already there. Withdrawing it afterwards would break the
    // record of a job they did.
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValue(addressedBooking("COMPLETED"));
    const { service } = makeService({ bookings });

    expect((await service.getOneForTalent("u-t", "b1")).role?.addressLine).toBe(
      "12 Zamalek St, Cairo",
    );
  });

  it("withholds it on an ISSUED offer the talent has not accepted", async () => {
    // Nobody has established a reason to hand out a location yet.
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValue(addressedBooking("ISSUED"));
    const { service } = makeService({ bookings });

    expect(
      (await service.getOneForTalent("u-t", "b1")).role?.addressLine,
    ).toBeNull();
  });

  it("withholds it once the talent has DECLINED", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValue(addressedBooking("DECLINED"));
    const { service } = makeService({ bookings });

    expect(
      (await service.getOneForTalent("u-t", "b1")).role?.addressLine,
    ).toBeNull();
  });

  it("withholds it once the producer has CANCELLED", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValue(addressedBooking("CANCELLED"));
    const { service } = makeService({ bookings });

    expect(
      (await service.getOneForTalent("u-t", "b1")).role?.addressLine,
    ).toBeNull();
  });

  it("withholds it from the producer-side read even when ACCEPTED", async () => {
    // Not a leak so much as a boundary: the producer reads their own shoot
    // address from ProjectView, and this preview has one reveal rule.
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValue(addressedBooking("ACCEPTED"));
    const { service } = makeService({ bookings });

    expect(
      (await service.getOneForProducer("u-p", "b1")).role?.addressLine,
    ).toBeNull();
  });

  it("withholds it from the thread offer card, which both parties read", async () => {
    const bookings = makeBookingRepo();
    bookings.findLatestForApplication.mockResolvedValue(
      addressedBooking("ACCEPTED"),
    );
    const { service } = makeService({ bookings });

    const view = await service.findLatestViewForApplication("a1");

    expect(view?.role?.addressLine).toBeNull();
  });

  it("reveals it in a talent-side LIST of accepted bookings", async () => {
    const bookings = makeBookingRepo();
    bookings.listForTalent.mockResolvedValue([addressedBooking("ACCEPTED")]);
    const { service } = makeService({ bookings });

    const result = await service.listForTalent("u-t", { limit: 20 } as never);

    expect(result.items[0].role?.addressLine).toBe("12 Zamalek St, Cairo");
  });

  it("withholds it in a producer-side LIST of accepted bookings", async () => {
    const bookings = makeBookingRepo();
    bookings.listForProducer.mockResolvedValue([addressedBooking("ACCEPTED")]);
    const { service } = makeService({ bookings });

    const result = await service.listForProducer("u-p", { limit: 20 } as never);

    expect(result.items[0].role?.addressLine).toBeNull();
  });
});

// Round 4 set 2: the Calendar is gone. BookingView keeps the deprecated
// `conflict` field for one release (the round-4 app parses it) and always
// sends null — including on the ISSUED offer that used to carry a check.
describe("booking conflict field (deprecated)", () => {
  it("is null on the talent's ISSUED offer", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValue(makeBookingRow({ status: "ISSUED" }));
    const { service } = makeService({ bookings });

    expect((await service.getOneForTalent("u-t", "b1")).conflict).toBeNull();
  });

  it("is null on the producer-side read", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValue(makeBookingRow({ status: "ISSUED" }));
    const { service } = makeService({ bookings });

    expect((await service.getOneForProducer("u-p", "b1")).conflict).toBeNull();
  });
});

// =============================================================================
// QA 2026-11-02 — guarded transitions. The repository reports a lost race;
// the service must turn each outcome into its specific 409.
// =============================================================================
describe("BookingService — guarded transitions (QA 2026-11-02)", () => {
  function shortlisted() {
    return {
      id: "a1",
      status: "SHORTLISTED",
      roleId: "r1",
      talentId: "t1",
      talent: { blockedProducers: [] as string[] },
      role: {
        id: "r1",
        closedAt: null,
        payStatus: "PAID",
        payAmountEgp: 50000,
        project: { id: "proj1", status: "PUBLISHED", producerId: "p1" },
      },
    };
  }

  it("maps a lost issue race (P2002 on the active-offer index) to BOOKING_ACTIVE_CONFLICT", async () => {
    const bookings = makeBookingRepo();
    bookings.findApplicationForIssue.mockResolvedValueOnce(shortlisted());
    bookings.findActiveByRoleAndTalent.mockResolvedValueOnce(null);
    const { Prisma } = jest.requireActual("@prisma/client");
    bookings.issueInTransaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("dup", {
        code: "P2002",
        clientVersion: "5",
      }),
    );
    const { service } = makeService({ bookings });
    await expect(service.issue("u-prod", "a1", {})).rejects.toThrow(
      BookingActiveConflictError,
    );
  });

  it("refuses to issue when the application left the shortlist under the lock", async () => {
    const bookings = makeBookingRepo();
    bookings.findApplicationForIssue.mockResolvedValueOnce(shortlisted());
    bookings.findActiveByRoleAndTalent.mockResolvedValueOnce(null);
    bookings.issueInTransaction.mockResolvedValueOnce(null);
    const { service } = makeService({ bookings });
    await expect(service.issue("u-prod", "a1", {})).rejects.toThrow(
      BookingApplicationNotBookableError,
    );
  });

  it.each([
    ["ROLE_FULL", BookingRoleFullError],
    ["APPLICATION_NOT_BOOKABLE", BookingApplicationNotBookableError],
    ["STALE", BookingInvalidTransitionError],
  ] as const)("accept outcome %s → its own error", async (kind, error) => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValueOnce(
      makeBookingRow({ status: "ISSUED" }),
    );
    bookings.acceptInTransaction.mockResolvedValueOnce({ kind });
    const events = { emitAsync: jest.fn() };
    const { service } = makeService({ bookings, events });
    await expect(service.accept("u-talent", "b1")).rejects.toThrow(error);
    expect(events.emitAsync).not.toHaveBeenCalled();
  });

  it.each([
    ["cancel", "cancelInTransaction", "ISSUED"],
    ["decline", "declineInTransaction", "ISSUED"],
  ] as const)(
    "%s that lost the race is a 409 and emits nothing",
    async (verb, repoMethod, status) => {
      const bookings = makeBookingRepo();
      bookings.findById.mockResolvedValueOnce(makeBookingRow({ status }));
      bookings[repoMethod].mockResolvedValueOnce(null);
      const events = { emitAsync: jest.fn() };
      const { service } = makeService({ bookings, events });
      const call =
        verb === "cancel"
          ? service.cancel("u-prod", "b1", {})
          : service.decline("u-talent", "b1", {});
      await expect(call).rejects.toThrow(BookingInvalidTransitionError);
      expect(events.emitAsync).not.toHaveBeenCalled();
    },
  );

  it("complete that lost the race is a 409", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValueOnce(
      makeBookingRow({ status: "ACCEPTED", acceptedAt: new Date() }),
    );
    bookings.completeInTransaction.mockResolvedValueOnce(null);
    const { service } = makeService({ bookings });
    await expect(service.complete("u-prod", "b1", {})).rejects.toThrow(
      BookingInvalidTransitionError,
    );
  });
});

// =============================================================================
// Round 4 simplification 02 — a booking is closed while its talent has blocked
// its producer: every action answers 403 BOOKING_CLOSED, for either side,
// whatever state the booking is in; reads still work.
// =============================================================================

describe("BookingService — closed by a block", () => {
  const blockedTalent = makeTalent({ blockedProducers: ["p1"] });

  function closedRow(overrides: Partial<BookingWithEmbeds> = {}) {
    return makeBookingRow({ talent: blockedTalent, ...overrides });
  }

  it.each([
    ["ISSUED", "accept", (s: BookingService) => s.accept("u-talent", "b1")],
    [
      "ISSUED",
      "decline",
      (s: BookingService) => s.decline("u-talent", "b1", {}),
    ],
    ["ACCEPTED", "cancel", (s: BookingService) => s.cancel("u-prod", "b1", {})],
    [
      "ACCEPTED",
      "complete",
      (s: BookingService) => s.complete("u-prod", "b1", {}),
    ],
    [
      "COMPLETED",
      "attestPayment",
      (s: BookingService) =>
        s.attestPayment("u-talent", "b1", { paidOnTime: true }),
    ],
    // A state the action would refuse anyway still answers BOOKING_CLOSED.
    [
      "CANCELLED",
      "cancel (terminal)",
      (s: BookingService) => s.cancel("u-prod", "b1", {}),
    ],
  ] as const)(
    "%s booking: %s → BOOKING_CLOSED, nothing written",
    async (status, _action, run) => {
      const bookings = makeBookingRepo();
      bookings.findById.mockResolvedValue(closedRow({ status }));
      const events = { emitAsync: jest.fn() };
      const { service } = makeService({ bookings, events });

      const err = await run(service).catch((e: unknown) => e);

      expect(err).toBeInstanceOf(BookingClosedError);
      expect(err).toMatchObject({ code: "BOOKING_CLOSED", status: 403 });
      // Neutral copy: never names the block.
      expect(JSON.stringify(err)).not.toMatch(/block/i);
      for (const write of [
        bookings.acceptInTransaction,
        bookings.declineInTransaction,
        bookings.cancelInTransaction,
        bookings.completeInTransaction,
        bookings.attestPaymentInTransaction,
      ]) {
        expect(write).not.toHaveBeenCalled();
      }
      expect(events.emitAsync).not.toHaveBeenCalled();
    },
  );

  it("refuses a new offer to a talent who blocked the producer", async () => {
    const bookings = makeBookingRepo();
    bookings.findApplicationForIssue.mockResolvedValueOnce({
      id: "a1",
      status: "SHORTLISTED",
      roleId: "r1",
      talentId: "t1",
      talent: { blockedProducers: ["p1"] },
      role: {
        id: "r1",
        closedAt: null,
        payStatus: "PAID",
        payAmountEgp: 50000,
        project: { id: "proj1", status: "PUBLISHED", producerId: "p1" },
      },
    });
    const { service } = makeService({ bookings });
    await expect(service.issue("u-prod", "a1", {})).rejects.toThrow(
      BookingClosedError,
    );
    expect(bookings.issueInTransaction).not.toHaveBeenCalled();
  });

  it("answers BOOKING_CLOSED when the block lands between the read and the transaction", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValueOnce(
      makeBookingRow({ status: "ISSUED" }),
    );
    bookings.acceptInTransaction.mockRejectedValueOnce(
      new BookingClosedError(),
    );
    const events = { emitAsync: jest.fn() };
    const { service } = makeService({ bookings, events });
    await expect(service.accept("u-talent", "b1")).rejects.toThrow(
      BookingClosedError,
    );
    expect(events.emitAsync).not.toHaveBeenCalled();
  });

  it("still serves the booking to both sides, marked closed", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValue(closedRow({ status: "COMPLETED" }));
    const { service } = makeService({ bookings });
    const forTalent = await service.getOneForTalent("u-talent", "b1");
    const forProducer = await service.getOneForProducer("u-prod", "b1");
    expect(forTalent.closed).toBe(true);
    expect(forProducer.closed).toBe(true);
  });

  it("auto-complete skips a closed booking (not a failure) and completes the rest", async () => {
    const bookings = makeBookingRepo();
    const open = makeBookingRow({ id: "b1", status: "ACCEPTED" });
    const closed = closedRow({ id: "b2", status: "ACCEPTED" });
    const raced = makeBookingRow({ id: "b3", status: "ACCEPTED" });
    bookings.findEligibleForAutoComplete.mockResolvedValue([
      open,
      closed,
      raced,
    ]);
    bookings.completeInTransaction
      .mockResolvedValueOnce({ ...open, status: "COMPLETED" })
      // Blocked after the sweep read it: the in-transaction check refuses.
      .mockRejectedValueOnce(new BookingClosedError());
    const { service } = makeService({ bookings });

    const result = await service.autoCompleteEligibleBookings(7);

    expect(result).toEqual({ count: 1, failed: 0 });
    expect(bookings.completeInTransaction).toHaveBeenCalledTimes(2);
    expect(bookings.completeInTransaction).not.toHaveBeenCalledWith(
      "b2",
      expect.anything(),
      expect.anything(),
    );
  });
});

describe("toBookingView — the same block-cancelled booking, both sides", () => {
  const row = makeBookingRow({
    status: "CANCELLED",
    cancelledAt: new Date("2026-12-16T10:00:00.000Z"),
    cancellationReason: null,
    cancelReasonCode: "BLOCKED",
    talent: makeTalent({ blockedProducers: ["p1"] }),
  });

  it("tells the talent why (BLOCKED) and marks it closed", () => {
    const view = toBookingView(row, "full", { viewer: "talent" });
    expect(view.status).toBe("CANCELLED");
    expect(view.cancelReasonCode).toBe("BLOCKED");
    expect(view.cancellationReason).toBeNull();
    expect(view.closed).toBe(true);
  });

  it("shows the producer a plain cancelled booking: no reason, no hint of a block", () => {
    const view = toBookingView(row, "full", { viewer: "producer" });
    expect(view.status).toBe("CANCELLED");
    expect(view.cancelReasonCode).toBeNull();
    expect(view.cancellationReason).toBeNull();
    expect(view.closed).toBe(true);
    expect(JSON.stringify(view)).not.toMatch(/block/i);
  });

  it("carries no reason code when the reader is not known", () => {
    expect(toBookingView(row, "role").cancelReasonCode).toBeNull();
    expect(toBookingView(row, "role").cancelledByViewer).toBe(false);
  });

  it("thread offer card: the reading side gets its own answer, still no address", () => {
    const forTalent = toBookingView(row, "role", { side: "talent" });
    const forProducer = toBookingView(row, "role", { side: "producer" });
    expect(forTalent.cancelReasonCode).toBe("BLOCKED");
    expect(forProducer.cancelReasonCode).toBeNull();
    expect(forTalent.cancelledByViewer).toBe(false);
    expect(forProducer.cancelledByViewer).toBe(false);
    // `side` never reveals the address: only `viewer` does.
    const accepted = addressedBooking("ACCEPTED");
    expect(
      toBookingView(accepted, "role", { side: "talent" }).role?.addressLine,
    ).toBeNull();
    expect(
      toBookingView(accepted, "role", { viewer: "talent" }).role?.addressLine,
    ).toBe(ADDRESSED_PROJECT.addressLine);
  });

  it("is open again once the producer is off the block list", () => {
    const unblocked = makeBookingRow({ status: "COMPLETED" });
    expect(toBookingView(unblocked, "full", { viewer: "talent" }).closed).toBe(
      false,
    );
    expect(
      toBookingView(unblocked, "full", { viewer: "producer" }).closed,
    ).toBe(false);
  });
});

describe("toBookingView — cancelledByViewer: who cancelled, from each side", () => {
  const cancelled = (cancelReasonCode: Booking["cancelReasonCode"]) =>
    makeBookingRow({
      status: "CANCELLED",
      cancelledAt: new Date("2026-12-16T10:00:00.000Z"),
      cancelReasonCode,
    });

  it.each([
    // code        producer  talent
    ["PRODUCER", true, false], // cancel, reject or un-shortlist
    ["TALENT", false, true], // a withdrawal cancelled the offer
    ["BLOCKED", false, false], // the talent blocked; nobody cancelled
    ["SYSTEM", false, false], // account closure, minor-roles cleanup
    [null, false, false], // an old row the backfill could not attribute
  ] as const)("%s → producer %s, talent %s", (code, producer, talent) => {
    const row = cancelled(code);
    expect(
      toBookingView(row, "full", { viewer: "producer" }).cancelledByViewer,
    ).toBe(producer);
    expect(
      toBookingView(row, "full", { viewer: "talent" }).cancelledByViewer,
    ).toBe(talent);
    expect(toBookingView(row, "full").cancelledByViewer).toBe(false);
  });

  it("is false on a booking that is not cancelled, whatever the column says", () => {
    const row = makeBookingRow({
      status: "ACCEPTED",
      cancelReasonCode: "PRODUCER",
    });
    expect(
      toBookingView(row, "full", { viewer: "producer" }).cancelledByViewer,
    ).toBe(false);
  });

  it("records the producer's own cancel as PRODUCER", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValueOnce(
      makeBookingRow({ status: "ACCEPTED", acceptedAt: new Date() }),
    );
    bookings.cancelInTransaction.mockResolvedValueOnce(
      makeBookingRow({ status: "CANCELLED", cancelReasonCode: "PRODUCER" }),
    );
    const { service } = makeService({ bookings });
    const view = await service.cancel("u-prod", "b1", {});
    expect(view.cancelledByViewer).toBe(true);
  });
});

// =============================================================================
// Profile phase B2 — talentAllergies. Health data, so the tests that matter
// assert the key stays ABSENT: only the producer's single read of an
// ACCEPTED booking carries it.
// =============================================================================
describe("talentAllergies (profile phase B2)", () => {
  const ALLERGIES = "peanuts, penicillin";

  function row(
    status: Booking["status"],
    talent: Partial<TalentProfile> = { allergies: ALLERGIES },
  ): BookingWithEmbeds {
    return makeBookingRow({ status, talent: makeTalent(talent) });
  }

  async function producerRead(booking: BookingWithEmbeds) {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValue(booking);
    const { service } = makeService({ bookings });
    return service.getOneForProducer("u-prod", "b1");
  }

  it("gives the booking's producer the allergies on an ACCEPTED booking", async () => {
    const view = await producerRead(row("ACCEPTED"));
    expect(view).toHaveProperty("talentAllergies", ALLERGIES);
  });

  it("sends null (key present) when the talent listed none", async () => {
    const view = await producerRead(row("ACCEPTED", { allergies: null }));
    expect("talentAllergies" in view).toBe(true);
    expect(view.talentAllergies).toBeNull();
  });

  it.each(["ISSUED", "DECLINED", "CANCELLED", "COMPLETED"] as const)(
    "leaves the key out on a %s booking",
    async (status) => {
      const view = await producerRead(row(status));
      expect("talentAllergies" in view).toBe(false);
      expect(JSON.stringify(view)).not.toContain("peanuts");
    },
  );

  it("leaves the key out once the talent has blocked the producer (closed)", async () => {
    const view = await producerRead(
      row("ACCEPTED", { allergies: ALLERGIES, blockedProducers: ["p1"] }),
    );
    expect(view.closed).toBe(true);
    expect("talentAllergies" in view).toBe(false);
  });

  it("does not let another producer read the booking (404, as before)", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValue(row("ACCEPTED"));
    const producers = makeProducerRepo({
      id: "p-other",
      userId: "u-other",
    } as ProducerProfile);
    const { service } = makeService({ bookings, producers });
    await expect(
      service.getOneForProducer("u-other", "b1"),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("leaves the key out of the talent's own read of an ACCEPTED booking", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValue(row("ACCEPTED"));
    const { service } = makeService({ bookings });
    const view = await service.getOneForTalent("u-talent", "b1");
    expect("talentAllergies" in view).toBe(false);
  });

  it("leaves the key out of both lists", async () => {
    const bookings = makeBookingRepo();
    bookings.listForProducer.mockResolvedValue([row("ACCEPTED")]);
    bookings.listForTalent.mockResolvedValue([row("ACCEPTED")]);
    const { service } = makeService({ bookings });
    const forProducer = await service.listForProducer("u-prod", { limit: 20 });
    const forTalent = await service.listForTalent("u-talent", { limit: 20 });
    expect("talentAllergies" in forProducer.items[0]).toBe(false);
    expect("talentAllergies" in forTalent.items[0]).toBe(false);
  });

  it.each(["producer", "talent", "unknown"] as const)(
    "leaves the key out of the thread offer card (side %s)",
    async (side) => {
      const bookings = makeBookingRepo();
      bookings.findLatestForApplication.mockResolvedValue(row("ACCEPTED"));
      const { service } = makeService({ bookings });
      const view = await service.findLatestViewForApplication("a1", side);
      expect(view).not.toBeNull();
      expect("talentAllergies" in view!).toBe(false);
    },
  );

  it("leaves the key out of the talent's accept response (ACCEPTED)", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValueOnce(row("ISSUED"));
    bookings.acceptInTransaction.mockResolvedValueOnce({
      kind: "OK",
      booking: makeBookingRow({
        status: "ACCEPTED",
        acceptedAt: new Date(),
        talent: makeTalent({ allergies: ALLERGIES }),
      }),
    });
    const { service } = makeService({ bookings });
    const view = await service.accept("u-talent", "b1");
    expect(view.status).toBe("ACCEPTED");
    expect("talentAllergies" in view).toBe(false);
  });

  it("is opt-in on the mapper: viewer and status alone never reveal it", () => {
    const accepted = row("ACCEPTED");
    expect(
      "talentAllergies" in
        toBookingView(accepted, "full", { viewer: "producer" }),
    ).toBe(false);
    for (const viewer of ["talent", "unknown"] as const) {
      expect(
        "talentAllergies" in
          toBookingView(accepted, "full", { viewer, talentAllergies: true }),
      ).toBe(false);
    }
    expect(
      "talentAllergies" in
        toBookingView(accepted, "full", {
          side: "producer",
          talentAllergies: true,
        }),
    ).toBe(false);
    expect(
      toBookingView(accepted, "full", {
        viewer: "producer",
        talentAllergies: true,
      }).talentAllergies,
    ).toBe(ALLERGIES);
  });

  it("parses against the shared schema with and without the key", () => {
    const withKey = toBookingView(row("ACCEPTED"), "full", {
      viewer: "producer",
      talentAllergies: true,
    });
    const withoutKey = toBookingView(row("ISSUED"), "full", {
      viewer: "producer",
      talentAllergies: true,
    });
    expect(BookingViewSchema.safeParse(withKey).success).toBe(true);
    expect(BookingViewSchema.safeParse(withoutKey).success).toBe(true);
    expect(
      BookingViewSchema.safeParse({ ...withKey, talentAllergies: null })
        .success,
    ).toBe(true);
  });
});

// =============================================================================
// UX phase B3b — producerPhone. The talent's mirror of talentAllergies: only
// the talent's own reads carry the key, and only an ACCEPTED booking the
// talent has not blocked carries the phone.
// =============================================================================
describe("producerPhone (UX phase B3b)", () => {
  const PHONE = "+201000000001";

  function row(
    status: Booking["status"],
    talent: Partial<TalentProfile> = {},
  ): BookingWithEmbeds {
    return makeBookingRow({ status, talent: makeTalent(talent) });
  }

  function withPhone(booking: BookingWithEmbeds) {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValue(booking);
    bookings.listForTalent.mockResolvedValue([booking]);
    bookings.listForProducer.mockResolvedValue([booking]);
    bookings.findProducerPhones.mockResolvedValue(new Map([["p1", PHONE]]));
    return makeService({ bookings });
  }

  it("gives the talent the project owner's phone on an ACCEPTED booking, read and listed", async () => {
    const { service, bookings } = withPhone(row("ACCEPTED"));
    const one = await service.getOneForTalent("u-talent", "b1");
    const list = await service.listForTalent("u-talent", { limit: 20 });
    expect(one).toHaveProperty("producerPhone", PHONE);
    expect(list.items[0]).toHaveProperty("producerPhone", PHONE);
    // Looked up for the project's owner.
    expect(bookings.findProducerPhones).toHaveBeenCalledWith(["p1"]);
  });

  it("sends null when the producer's account has no phone", async () => {
    const { service, bookings } = withPhone(row("ACCEPTED"));
    bookings.findProducerPhones.mockResolvedValue(new Map([["p1", null]]));
    const one = await service.getOneForTalent("u-talent", "b1");
    expect("producerPhone" in one).toBe(true);
    expect(one.producerPhone).toBeNull();
  });

  it.each(["ISSUED", "DECLINED", "CANCELLED", "COMPLETED"] as const)(
    "sends null on a %s booking, and looks nothing up",
    async (status) => {
      const { service, bookings } = withPhone(row(status));
      const one = await service.getOneForTalent("u-talent", "b1");
      const list = await service.listForTalent("u-talent", { limit: 20 });
      expect(one.producerPhone).toBeNull();
      expect(list.items[0].producerPhone).toBeNull();
      expect(bookings.findProducerPhones).toHaveBeenCalledWith([]);
      expect(JSON.stringify([one, list])).not.toContain(PHONE);
    },
  );

  it("sends null once the talent has blocked the producer (closed)", async () => {
    const { service } = withPhone(
      row("ACCEPTED", { blockedProducers: ["p1"] }),
    );
    const one = await service.getOneForTalent("u-talent", "b1");
    expect(one.closed).toBe(true);
    expect(one.producerPhone).toBeNull();
  });

  it("leaves the key out of the producer's reads", async () => {
    const { service } = withPhone(row("ACCEPTED"));
    const one = await service.getOneForProducer("u-prod", "b1");
    const list = await service.listForProducer("u-prod", { limit: 20 });
    expect("producerPhone" in one).toBe(false);
    expect("producerPhone" in list.items[0]).toBe(false);
  });

  it.each(["producer", "talent", "unknown"] as const)(
    "leaves the key out of the thread offer card (side %s)",
    async (side) => {
      const bookings = makeBookingRepo();
      bookings.findLatestForApplication.mockResolvedValue(row("ACCEPTED"));
      const { service } = makeService({ bookings });
      const view = await service.findLatestViewForApplication("a1", side);
      expect("producerPhone" in view!).toBe(false);
    },
  );

  it("does not let another talent read the booking (404, as before)", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValue(row("ACCEPTED"));
    const talents = makeTalentRepo({
      id: "t-other",
      userId: "u-other",
    } as TalentProfile);
    const { service } = makeService({ bookings, talents });
    await expect(
      service.getOneForTalent("u-other", "b1"),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(bookings.findProducerPhones).not.toHaveBeenCalled();
  });

  it("is opt-in on the mapper and reveals to the talent only", () => {
    const accepted = row("ACCEPTED");
    expect(
      "producerPhone" in toBookingView(accepted, "full", { viewer: "talent" }),
    ).toBe(false);
    for (const viewer of ["producer", "unknown"] as const) {
      expect(
        "producerPhone" in
          toBookingView(accepted, "full", { viewer, producerPhone: PHONE }),
      ).toBe(false);
    }
    expect(
      toBookingView(accepted, "full", {
        viewer: "talent",
        producerPhone: PHONE,
      }).producerPhone,
    ).toBe(PHONE);
    expect(
      toBookingView(row("COMPLETED"), "full", {
        viewer: "talent",
        producerPhone: PHONE,
      }).producerPhone,
    ).toBeNull();
  });

  it("parses against the shared schema with and without the key", () => {
    const withKey = toBookingView(row("ACCEPTED"), "full", {
      viewer: "talent",
      producerPhone: PHONE,
    });
    const withoutKey = toBookingView(row("ACCEPTED"), "full", {
      viewer: "producer",
    });
    expect(BookingViewSchema.safeParse(withKey).success).toBe(true);
    expect(BookingViewSchema.safeParse(withoutKey).success).toBe(true);
  });
});

// =============================================================================
// UX phase B6 — a project's team members act on its bookings through the
// permission matrix; the booking stays the project's (its producer's).
// =============================================================================
describe("BookingService — project team (UX phase B6)", () => {
  const ALLERGIES = "peanuts";

  /** u-member (producer p-member) on proj1, which p1 owns. */
  function asMember(
    permission: "EDITOR" | "REVIEWER" | "VIEWER",
    bookings = makeBookingRepo(),
  ) {
    const { access, team } = fakeProjectAccess({
      members: { "proj1:u-member": permission },
    });
    const producers = makeProducerRepo({
      id: "p-member",
      userId: "u-member",
    } as ProducerProfile);
    return {
      ...makeService({ bookings, producers, access }),
      team,
    };
  }

  function shortlistedOnProj1(blockedProducers: string[] = []) {
    return {
      id: "a1",
      status: "SHORTLISTED",
      roleId: "r1",
      talentId: "t1",
      talent: { blockedProducers },
      role: {
        id: "r1",
        closedAt: null,
        payStatus: "PAID",
        payAmountEgp: 50000,
        project: { id: "proj1", status: "PUBLISHED", producerId: "p1" },
      },
    };
  }

  it("lets an editor send an offer; it is the project's, not the editor's", async () => {
    const bookings = makeBookingRepo();
    bookings.findApplicationForIssue.mockResolvedValueOnce(
      shortlistedOnProj1(),
    );
    bookings.findActiveByRoleAndTalent.mockResolvedValueOnce(null);
    bookings.issueInTransaction.mockResolvedValueOnce(makeBookingRow());
    const { service } = asMember("EDITOR", bookings);

    await service.issue("u-member", "a1", { note: "ok" });

    const [, data, pair] = bookings.issueInTransaction.mock.calls[0];
    expect(data.producer).toEqual({ connect: { id: "p1" } });
    expect(pair).toEqual({ talentId: "t1", producerId: "p1" });
  });

  it.each(["REVIEWER", "VIEWER"] as const)(
    "refuses a %s's offer with 403 PROJECT_PERMISSION_DENIED",
    async (permission) => {
      const bookings = makeBookingRepo();
      bookings.findApplicationForIssue.mockResolvedValueOnce(
        shortlistedOnProj1(),
      );
      const { service } = asMember(permission, bookings);
      await expect(
        service.issue("u-member", "a1", { note: "ok" }),
      ).rejects.toMatchObject({
        code: "PROJECT_PERMISSION_DENIED",
        params: { permission, action: "OFFER_SEND" },
      });
      expect(bookings.issueInTransaction).not.toHaveBeenCalled();
    },
  );

  it("answers an offer from a member the talent blocked like an unknown application (404)", async () => {
    const bookings = makeBookingRepo();
    bookings.findApplicationForIssue.mockResolvedValueOnce(
      shortlistedOnProj1(["p-member"]),
    );
    const { service } = asMember("EDITOR", bookings);
    await expect(
      service.issue("u-member", "a1", { note: "ok" }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(bookings.issueInTransaction).not.toHaveBeenCalled();
  });

  it("refuses a member's offer when the talent blocked the project's producer (BOOKING_CLOSED)", async () => {
    const bookings = makeBookingRepo();
    bookings.findApplicationForIssue.mockResolvedValueOnce(
      shortlistedOnProj1(["p1"]),
    );
    const { service } = asMember("EDITOR", bookings);
    await expect(
      service.issue("u-member", "a1", { note: "ok" }),
    ).rejects.toBeInstanceOf(BookingClosedError);
  });

  it("refuses a reviewer's cancel; hides the booking from a blocked editor (404)", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValue(makeBookingRow({ status: "ISSUED" }));
    const reviewer = asMember("REVIEWER", bookings);
    await expect(
      reviewer.service.cancel("u-member", "b1", {}),
    ).rejects.toMatchObject({ code: "PROJECT_PERMISSION_DENIED" });

    bookings.findById.mockResolvedValue(
      makeBookingRow({
        status: "ISSUED",
        talent: makeTalent({ blockedProducers: ["p-member"] }),
      }),
    );
    const editor = asMember("EDITOR", bookings);
    await expect(
      editor.service.cancel("u-member", "b1", {}),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      editor.service.getOneForProducer("u-member", "b1"),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(bookings.cancelInTransaction).not.toHaveBeenCalled();
  });

  it("shows the allergies to an editor, never to a reviewer or a viewer", async () => {
    const read = async (
      permission: "EDITOR" | "REVIEWER" | "VIEWER",
      blockedProducers: string[] = [],
    ) => {
      const bookings = makeBookingRepo();
      bookings.findById.mockResolvedValue(
        makeBookingRow({
          status: "ACCEPTED",
          talent: makeTalent({ allergies: ALLERGIES, blockedProducers }),
        }),
      );
      return asMember(permission, bookings).service.getOneForProducer(
        "u-member",
        "b1",
      );
    };
    expect(await read("EDITOR")).toHaveProperty("talentAllergies", ALLERGIES);
    for (const view of [
      await read("REVIEWER"),
      await read("VIEWER"),
      // The owner's rule: a talent who blocked the project's producer.
      await read("EDITOR", ["p1"]),
    ]) {
      expect("talentAllergies" in view).toBe(false);
    }
  });

  it("answers a removed member like a stranger: 404", async () => {
    const bookings = makeBookingRepo();
    bookings.findById.mockResolvedValue(makeBookingRow());
    const { service, team } = asMember("EDITOR", bookings);
    delete team.members["proj1:u-member"];
    await expect(
      service.getOneForProducer("u-member", "b1"),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

// =============================================================================
// UX phase B8 — reply-by and usage terms on the offer; the talent's own
// attendance and "shoot done" stamps.
// =============================================================================

describe("checkReplyBy", () => {
  // 22:30Z on 21 Dec is 00:30 on 22 Dec in Cairo (UTC+2).
  const NOW = new Date("2026-12-21T22:30:00.000Z");

  it("accepts today in Cairo and any later day without a shoot start", () => {
    expect(checkReplyBy("2026-12-22", null, NOW)).toBe("2026-12-22");
    expect(checkReplyBy("2027-03-01", null, NOW)).toBe("2027-03-01");
  });

  it("refuses a day already over in Cairo", () => {
    expect(() => checkReplyBy("2026-12-21", null, NOW)).toThrow(
      ValidationError,
    );
  });

  it("accepts up to the shoot's first day, not after", () => {
    const shootStart = new Date("2027-01-10T00:00:00.000Z");
    expect(checkReplyBy("2027-01-10", shootStart, NOW)).toBe("2027-01-10");
    let err: unknown = null;
    try {
      checkReplyBy("2027-01-11", shootStart, NOW);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).params).toMatchObject({
      field: "replyBy",
      shootStart: "2027-01-10",
    });
  });
});

describe("hasReplyByPassed", () => {
  it("is false through the whole Cairo day, true after it", () => {
    expect(
      hasReplyByPassed("2026-12-22", new Date("2026-12-22T21:59:00.000Z")),
    ).toBe(false);
    expect(
      hasReplyByPassed("2026-12-22", new Date("2026-12-22T22:00:00.000Z")),
    ).toBe(true);
    expect(hasReplyByPassed(null, new Date())).toBe(false);
  });
});

describe("BookingService.issue — reply-by and usage terms", () => {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const preflight = (shootStart: Date | null) => ({
    id: "a1",
    status: "SHORTLISTED",
    roleId: "r1",
    talentId: "t1",
    talent: { blockedProducers: [] as string[] },
    role: {
      id: "r1",
      closedAt: null,
      payStatus: "PAID",
      payAmountEgp: 50000,
      project: {
        id: "proj1",
        status: "PUBLISHED",
        producerId: "p1",
        shootStart,
      },
    },
  });
  const day = (offsetDays: number) =>
    new Date(Date.now() + offsetDays * DAY_MS).toISOString().slice(0, 10);

  it("stores the reply-by day and redacted usage terms", async () => {
    const bookings = makeBookingRepo();
    bookings.findApplicationForIssue.mockResolvedValueOnce(preflight(null));
    bookings.findActiveByRoleAndTalent.mockResolvedValueOnce(null);
    bookings.issueInTransaction.mockResolvedValueOnce(makeBookingRow());
    const { service } = makeService({ bookings });
    const replyBy = day(3);
    await service.issue("u-prod", "a1", {
      replyBy,
      usageTerms: "Web and TV, 2 years. Questions: 01011122233",
    });
    expect(bookings.issueInTransaction).toHaveBeenCalledWith(
      "a1",
      expect.objectContaining({
        replyBy: new Date(`${replyBy}T00:00:00.000Z`),
        usageTerms: "Web and TV, 2 years. Questions: [hidden]",
      }),
      PAIR,
      { userId: "u-prod", items: [] },
    );
  });

  it("stores NULLs for an old build's offer without them", async () => {
    const bookings = makeBookingRepo();
    bookings.findApplicationForIssue.mockResolvedValueOnce(preflight(null));
    bookings.findActiveByRoleAndTalent.mockResolvedValueOnce(null);
    bookings.issueInTransaction.mockResolvedValueOnce(makeBookingRow());
    const { service } = makeService({ bookings });
    await service.issue("u-prod", "a1", {});
    expect(bookings.issueInTransaction).toHaveBeenCalledWith(
      "a1",
      expect.objectContaining({ replyBy: null, usageTerms: null }),
      PAIR,
      { userId: "u-prod", items: [] },
    );
  });

  it("refuses a past day or one after the shoot starts, writing nothing", async () => {
    for (const [replyBy, shootStart] of [
      [day(-2), null],
      [day(10), new Date(Date.now() + 5 * DAY_MS)],
    ] as const) {
      const bookings = makeBookingRepo();
      bookings.findApplicationForIssue.mockResolvedValueOnce(
        preflight(shootStart),
      );
      const { service } = makeService({ bookings });
      await expect(
        service.issue("u-prod", "a1", { replyBy }),
      ).rejects.toBeInstanceOf(ValidationError);
      expect(bookings.issueInTransaction).not.toHaveBeenCalled();
    }
  });
});

describe("BookingService — the talent's own stamps", () => {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const accepted = (overrides: Partial<BookingWithEmbeds> = {}) =>
    makeBookingRow({ status: "ACCEPTED", ...overrides });
  const withShoot = (
    row: BookingWithEmbeds,
    shootStart: Date | null,
    shootEnd: Date | null,
  ): BookingWithEmbeds => ({
    ...row,
    role: { ...row.role, project: makeProject({ shootStart, shootEnd }) },
  });

  describe("confirmAttendance", () => {
    it("stamps an ACCEPTED booking and shows it, status unchanged, no event", async () => {
      const bookings = makeBookingRepo();
      bookings.findById.mockResolvedValueOnce(accepted());
      const at = new Date("2026-12-22T09:00:00.000Z");
      bookings.stampTalentSideInTransaction.mockResolvedValueOnce(
        accepted({ talentAttendanceConfirmedAt: at }),
      );
      const { service, events } = makeService({ bookings });
      const view = await service.confirmAttendance("u-talent", "b1");
      expect(bookings.stampTalentSideInTransaction).toHaveBeenCalledWith(
        "b1",
        "a1",
        PAIR,
        "talentAttendanceConfirmedAt",
      );
      expect(view.status).toBe("ACCEPTED");
      expect(view.talentAttendanceConfirmedAt).toBe(at.toISOString());
      expect(events.emitAsync).not.toHaveBeenCalled();
    });

    it("is idempotent: a repeat keeps the first time and writes nothing", async () => {
      const bookings = makeBookingRepo();
      const first = new Date("2026-12-20T09:00:00.000Z");
      bookings.findById.mockResolvedValueOnce(
        accepted({ talentAttendanceConfirmedAt: first }),
      );
      const { service } = makeService({ bookings });
      const view = await service.confirmAttendance("u-talent", "b1");
      expect(view.talentAttendanceConfirmedAt).toBe(first.toISOString());
      expect(bookings.stampTalentSideInTransaction).not.toHaveBeenCalled();
    });

    it.each(["ISSUED", "DECLINED", "CANCELLED", "COMPLETED"] as const)(
      "refuses a %s booking with the invalid-transition error",
      async (status) => {
        const bookings = makeBookingRepo();
        bookings.findById.mockResolvedValueOnce(makeBookingRow({ status }));
        const { service } = makeService({ bookings });
        await expect(
          service.confirmAttendance("u-talent", "b1"),
        ).rejects.toBeInstanceOf(BookingInvalidTransitionError);
        expect(bookings.stampTalentSideInTransaction).not.toHaveBeenCalled();
      },
    );

    it("404s another talent's booking", async () => {
      const bookings = makeBookingRepo();
      bookings.findById.mockResolvedValueOnce(
        accepted({ talentId: "t-other" }),
      );
      const { service } = makeService({ bookings });
      await expect(
        service.confirmAttendance("u-talent", "b1"),
      ).rejects.toBeInstanceOf(NotFoundError);
    });

    it("answers BOOKING_CLOSED on a booking closed by a block", async () => {
      const bookings = makeBookingRepo();
      bookings.findById.mockResolvedValueOnce(
        accepted({ talent: makeTalent({ blockedProducers: ["p1"] }) }),
      );
      const { service } = makeService({ bookings });
      await expect(
        service.confirmAttendance("u-talent", "b1"),
      ).rejects.toBeInstanceOf(BookingClosedError);
    });

    it("is a 409 when the booking left ACCEPTED under the lock", async () => {
      const bookings = makeBookingRepo();
      bookings.findById.mockResolvedValueOnce(accepted());
      bookings.stampTalentSideInTransaction.mockResolvedValueOnce(null);
      const { service } = makeService({ bookings });
      await expect(
        service.confirmAttendance("u-talent", "b1"),
      ).rejects.toBeInstanceOf(BookingInvalidTransitionError);
    });
  });

  describe("completeAsTalent", () => {
    it("stamps talentCompletedAt once the shoot is over; the status stays ACCEPTED", async () => {
      const bookings = makeBookingRepo();
      bookings.findById.mockResolvedValueOnce(
        withShoot(
          accepted(),
          new Date(Date.now() - 5 * DAY_MS),
          new Date(Date.now() - 2 * DAY_MS),
        ),
      );
      const at = new Date();
      bookings.stampTalentSideInTransaction.mockResolvedValueOnce(
        accepted({ talentCompletedAt: at }),
      );
      const { service, events } = makeService({ bookings });
      const view = await service.completeAsTalent("u-talent", "b1");
      expect(bookings.stampTalentSideInTransaction).toHaveBeenCalledWith(
        "b1",
        "a1",
        PAIR,
        "talentCompletedAt",
      );
      expect(view.status).toBe("ACCEPTED");
      expect(view.completedAt).toBeNull();
      expect(view.talentCompletedAt).toBe(at.toISOString());
      expect(bookings.completeInTransaction).not.toHaveBeenCalled();
      expect(events.emitAsync).not.toHaveBeenCalled();
    });

    it("trusts a project without dates, like the producer's complete", async () => {
      const bookings = makeBookingRepo();
      bookings.findById.mockResolvedValueOnce(
        withShoot(accepted(), null, null),
      );
      bookings.stampTalentSideInTransaction.mockResolvedValueOnce(
        accepted({ talentCompletedAt: new Date() }),
      );
      const { service } = makeService({ bookings });
      await expect(
        service.completeAsTalent("u-talent", "b1"),
      ).resolves.toMatchObject({ status: "ACCEPTED" });
    });

    it("refuses before the shoot ends", async () => {
      const bookings = makeBookingRepo();
      bookings.findById.mockResolvedValueOnce(
        withShoot(
          accepted(),
          new Date(Date.now() - DAY_MS),
          new Date(Date.now() + 3 * DAY_MS),
        ),
      );
      const { service } = makeService({ bookings });
      await expect(
        service.completeAsTalent("u-talent", "b1"),
      ).rejects.toBeInstanceOf(BookingInvalidTransitionError);
      expect(bookings.stampTalentSideInTransaction).not.toHaveBeenCalled();
    });

    it("is idempotent: a repeat keeps the first time, even once COMPLETED", async () => {
      const bookings = makeBookingRepo();
      const first = new Date("2026-12-20T09:00:00.000Z");
      bookings.findById.mockResolvedValueOnce(
        makeBookingRow({ status: "COMPLETED", talentCompletedAt: first }),
      );
      const { service } = makeService({ bookings });
      const view = await service.completeAsTalent("u-talent", "b1");
      expect(view.talentCompletedAt).toBe(first.toISOString());
      expect(bookings.stampTalentSideInTransaction).not.toHaveBeenCalled();
    });

    it.each(["ISSUED", "COMPLETED", "CANCELLED"] as const)(
      "refuses a %s booking",
      async (status) => {
        const bookings = makeBookingRepo();
        bookings.findById.mockResolvedValueOnce(makeBookingRow({ status }));
        const { service } = makeService({ bookings });
        await expect(
          service.completeAsTalent("u-talent", "b1"),
        ).rejects.toBeInstanceOf(BookingInvalidTransitionError);
      },
    );

    it("404s another talent's booking", async () => {
      const bookings = makeBookingRepo();
      bookings.findById.mockResolvedValueOnce(
        accepted({ talentId: "t-other" }),
      );
      const { service } = makeService({ bookings });
      await expect(
        service.completeAsTalent("u-talent", "b1"),
      ).rejects.toBeInstanceOf(NotFoundError);
    });
  });
});

describe("toBookingView — UX phase B8 keys", () => {
  it("shows the same reply-by, terms and stamps to both sides", () => {
    const row = makeBookingRow({
      status: "ACCEPTED",
      replyBy: new Date("2099-01-05T00:00:00.000Z"),
      usageTerms: "Web only, 1 year",
      talentAttendanceConfirmedAt: new Date("2026-12-20T09:00:00.000Z"),
      talentCompletedAt: null,
    });
    for (const viewer of ["talent", "producer"] as const) {
      const view = BookingViewSchema.parse(
        toBookingView(row, "full", { viewer }),
      );
      expect(view).toMatchObject({
        replyBy: "2099-01-05",
        replyByPassed: false,
        usageTerms: "Web only, 1 year",
        talentAttendanceConfirmedAt: "2026-12-20T09:00:00.000Z",
        talentCompletedAt: null,
      });
    }
  });

  it("answers nulls (and replyByPassed false) for a booking without them", () => {
    const view = toBookingView(makeBookingRow(), "full", { viewer: "talent" });
    expect(view).toMatchObject({
      replyBy: null,
      replyByPassed: false,
      usageTerms: null,
      talentAttendanceConfirmedAt: null,
      talentCompletedAt: null,
    });
  });
});
