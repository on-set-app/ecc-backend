import type { Booking, ProducerProfile, Project, Role } from "@prisma/client";

import { CreditsService } from "./credits.service";
import type {
  CreditRow,
  CreditsRepository,
  ProductionRow,
} from "./credits.repository";

type RepoMock = {
  listCreditsForTalent: jest.Mock;
  countCreditsForTalent: jest.Mock;
  listProductionsForProducer: jest.Mock;
  countProductionsForProducer: jest.Mock;
};

function makeRepo(): RepoMock {
  return {
    listCreditsForTalent: jest.fn(),
    countCreditsForTalent: jest.fn(),
    listProductionsForProducer: jest.fn(),
    countProductionsForProducer: jest.fn(),
  };
}

// =============================================================================
// Test fixture helpers — build a CreditRow (Booking + nested role + project +
// producer) with sensible defaults for the columns the mapper actually reads.
// =============================================================================

function makeProducer(
  overrides: Partial<ProducerProfile> = {},
): ProducerProfile {
  const now = new Date("2026-01-01T00:00:00Z");
  return {
    hiddenAt: null,
    hiddenReason: null,
    hiddenBy: null,
    id: "p1",
    userId: "pu1",
    companyName: "Phoenix Pictures",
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
    firstProjectApprovedAt: now,
    canSearchTalent: true,
    applicantsSeenAt: null,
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
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    ...overrides,
  };
}

function makeProject(overrides: Partial<Project> = {}): Project {
  const now = new Date("2026-04-01T00:00:00Z");
  return {
    heldAt: null,
    heldFromStatus: null,
    hiddenAt: null,
    hiddenReason: null,
    hiddenBy: null,
    approvedSnapshot: null,
    id: "proj1",
    producerId: "p1",
    firstPublishedAt: null,
    submittedAt: null,
    title: "Crossroads",
    type: "FILM",
    typeKey: "FILM",
    description: "A feature film",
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
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    ...overrides,
  };
}

function makeRole(overrides: Partial<Role> = {}): Role {
  const now = new Date("2026-04-01T00:00:00Z");
  return {
    heldAt: null,
    id: "role1",
    projectId: "proj1",
    title: "Lead Detective",
    headcount: 1,
    gender: null,
    ageMin: null,
    ageMax: null,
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
    description: "Lead role",
    closedAt: null,
    autoClosedAt: null,
    createdAt: now,
    ...overrides,
  };
}

function makeCreditRow(overrides: Partial<Booking> = {}): CreditRow {
  const now = new Date("2026-05-06T00:00:00Z");
  const producer = makeProducer();
  const project = makeProject();
  const role = makeRole();
  const booking: Booking = {
    heldAt: null,
    id: "b1",
    applicationId: "app1",
    roleId: "role1",
    talentId: "t1",
    producerId: "p1",
    status: "COMPLETED",
    agreedPayStatus: "PAID",
    agreedPayAmountEgp: 50000,
    note: null,
    cancellationReason: null,
    cancelReasonCode: null,
    declineReason: null,
    issuedAt: now,
    acceptedAt: now,
    declinedAt: null,
    cancelledAt: null,
    completedAt: now,
    paidOnTime: null,
    paidOnTimeAt: null,
    // UX phase B8: none set.
    replyBy: null,
    usageTerms: null,
    talentAttendanceConfirmedAt: null,
    talentCompletedAt: null,
    callTime: null,
    prepNotes: null,
    shootReminderSentAt: null,
    shootDayNotifiedAt: null,
    ratingReminderSentAt: null,
    ...overrides,
  };
  // Cast: the runtime-guard test deliberately passes completedAt:null to
  // exercise the mapper's defensive check, which CreditRow's narrowed type
  // would otherwise reject at compile time.
  return {
    ...booking,
    role: { ...role, project },
    producer,
  } as unknown as CreditRow;
}

function makeProductionRow(
  overrides: Partial<ProductionRow> = {},
): ProductionRow {
  return {
    projectId: "proj1",
    projectTitle: "Crossroads",
    projectType: "FILM",
    projectTypeKey: "FILM",
    city: "Cairo",
    talentCount: 4,
    lastCompletedAt: new Date("2026-05-06T00:00:00Z"),
    ...overrides,
  };
}

// =============================================================================
// Tests
// =============================================================================

describe("CreditsService", () => {
  let repo: RepoMock;
  let service: CreditsService;

  beforeEach(() => {
    repo = makeRepo();
    service = new CreditsService(repo as unknown as CreditsRepository);
  });

  describe("getEmbeddedCreditsForTalent", () => {
    it("returns empty list + zero total for a talent with no completed bookings", async () => {
      repo.listCreditsForTalent.mockResolvedValue([]);
      repo.countCreditsForTalent.mockResolvedValue(0);

      const result = await service.getEmbeddedCreditsForTalent("t1");

      expect(result.credits).toEqual([]);
      expect(result.creditsTotal).toBe(0);
      expect(repo.listCreditsForTalent).toHaveBeenCalledWith({
        talentId: "t1",
        limit: 5,
      });
    });

    it("returns mapped credits + total for a talent with completed bookings", async () => {
      const row = makeCreditRow();
      repo.listCreditsForTalent.mockResolvedValue([row]);
      repo.countCreditsForTalent.mockResolvedValue(1);

      const result = await service.getEmbeddedCreditsForTalent("t1");

      expect(result.creditsTotal).toBe(1);
      expect(result.credits).toHaveLength(1);
      expect(result.credits[0]).toMatchObject({
        bookingId: "b1",
        projectId: "proj1",
        projectTitle: "Crossroads",
        projectType: "FILM",
        projectTypeKey: "FILM",
        roleTitle: "Lead Detective",
        producerId: "p1",
        producerCompanyName: "Phoenix Pictures",
        producerVerified: true,
        completedAt: "2026-05-06T00:00:00.000Z",
      });
    });

    it("caps the embedded panel at 5 entries even when more rows are returned", async () => {
      // Repo returns up to limit+1 = 6 rows; service should slice to 5.
      const rows = Array.from({ length: 6 }, (_, i) =>
        makeCreditRow({ id: `b${i + 1}` }),
      );
      repo.listCreditsForTalent.mockResolvedValue(rows);
      repo.countCreditsForTalent.mockResolvedValue(12);

      const result = await service.getEmbeddedCreditsForTalent("t1");

      expect(result.credits).toHaveLength(5);
      expect(result.creditsTotal).toBe(12);
    });

    it("throws if the repo returns a row with null completedAt (broken invariant)", async () => {
      const broken = makeCreditRow({ completedAt: null });
      repo.listCreditsForTalent.mockResolvedValue([broken]);
      repo.countCreditsForTalent.mockResolvedValue(1);

      await expect(service.getEmbeddedCreditsForTalent("t1")).rejects.toThrow(
        /null completedAt/,
      );
    });
  });

  describe("getEmbeddedProductionsForProducer", () => {
    it("returns empty list + zero total for a producer with no productions", async () => {
      repo.listProductionsForProducer.mockResolvedValue([]);
      repo.countProductionsForProducer.mockResolvedValue(0);

      const result = await service.getEmbeddedProductionsForProducer("p1");

      expect(result.productions).toEqual([]);
      expect(result.productionsTotal).toBe(0);
      expect(repo.listProductionsForProducer).toHaveBeenCalledWith("p1", 5);
    });

    it("maps production rows to ProductionView shape", async () => {
      repo.listProductionsForProducer.mockResolvedValue([
        makeProductionRow({ talentCount: 4 }),
      ]);
      repo.countProductionsForProducer.mockResolvedValue(1);

      const result = await service.getEmbeddedProductionsForProducer("p1");

      expect(result.productionsTotal).toBe(1);
      expect(result.productions[0]).toEqual({
        projectId: "proj1",
        projectTitle: "Crossroads",
        projectType: "FILM",
        projectTypeKey: "FILM",
        city: "Cairo",
        talentCount: 4,
        lastCompletedAt: "2026-05-06T00:00:00.000Z",
      });
    });

    it("rejects unknown ProjectType from raw query (drift signal)", async () => {
      repo.listProductionsForProducer.mockResolvedValue([
        makeProductionRow({ projectType: "PODCAST" as never }),
      ]);
      repo.countProductionsForProducer.mockResolvedValue(1);

      await expect(
        service.getEmbeddedProductionsForProducer("p1"),
      ).rejects.toThrow(/Unknown ProjectType/);
    });
  });

  describe("listCreditsForTalent (paginated drilldown)", () => {
    it("returns nextCursor=null when fewer than limit+1 rows come back", async () => {
      const rows = Array.from({ length: 3 }, (_, i) =>
        makeCreditRow({ id: `b${i + 1}` }),
      );
      repo.listCreditsForTalent.mockResolvedValue(rows);

      const result = await service.listCreditsForTalent("t1", { limit: 20 });

      expect(result.items).toHaveLength(3);
      expect(result.nextCursor).toBeNull();
    });

    it("returns nextCursor = last row id when limit+1 rows come back", async () => {
      const rows = Array.from({ length: 21 }, (_, i) =>
        makeCreditRow({ id: `b${i + 1}` }),
      );
      repo.listCreditsForTalent.mockResolvedValue(rows);

      const result = await service.listCreditsForTalent("t1", { limit: 20 });

      expect(result.items).toHaveLength(20);
      expect(result.nextCursor).toBe("b20");
    });

    it("forwards cursor to the repo when supplied", async () => {
      repo.listCreditsForTalent.mockResolvedValue([]);

      await service.listCreditsForTalent("t1", { cursor: "b5", limit: 20 });

      expect(repo.listCreditsForTalent).toHaveBeenCalledWith({
        talentId: "t1",
        cursorId: "b5",
        limit: 20,
      });
    });
  });
});
