import { NotFoundError } from "../../common/errors/app-error";
import type { PrismaService } from "../../infra/prisma/prisma.service";

import { ProjectReviewService } from "./project-review.service";
import type { ProjectRepository } from "./project.repository";

const NOW = new Date("2026-08-21T12:00:00Z");

function makeProject(overrides: Record<string, unknown> = {}) {
  return {
    id: "p1",
    producerId: "prod-1",
    title: "Feature film — lead",
    type: "FILM",
    typeKey: "FILM",
    description: "Honest description.",
    shootStart: null,
    shootEnd: null,
    city: "Cairo",
    governorate: "Cairo",
    addressLine: null,
    status: "PENDING_REVIEW",
    applyDeadline: null,
    coverUrl: null,
    moderatedAt: null,
    moderatedBy: null,
    rejectionReason: null,
    rolesFrozen: false,
    closedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    deletedAt: null,
    roles: [
      {
        id: "r1",
        projectId: "p1",
        title: "Lead",
        headcount: 1,
        gender: "ANY",
        ageMin: 25,
        ageMax: 35,
        category: "ACTOR",
        categories: ["ACTOR"],
        requiredSkills: [],
        preferredSkills: [],
        ageGroup: null,
        dialects: [],
        payStatus: "PAID",
        payAmountEgp: 1500,
        description: "Pay a deposit to hold your slot",
        closedAt: null,
        autoClosedAt: null,
        createdAt: NOW,
      },
    ],
    ...overrides,
  };
}

function makeDeps() {
  const repo = { findById: jest.fn() };
  const prisma = {
    producerProfile: {
      findUnique: jest.fn().mockResolvedValue({
        id: "prod-1",
        companyName: "Nile Films",
        companyType: "PRODUCTION_HOUSE",
        city: "Cairo",
        governorate: "Cairo",
        verified: false,
        entityType: "COMPANY",
        user: {
          phone: "+201000000002",
          fullName: "Producer Two",
          createdAt: new Date("2026-08-19T12:00:00Z"),
        },
      }),
    },
    verification: {
      findFirst: jest.fn().mockResolvedValue({ status: "PENDING" }),
    },
    project: {
      groupBy: jest.fn().mockResolvedValue([
        { status: "PUBLISHED", _count: { _all: 2 } },
        { status: "REJECTED", _count: { _all: 1 } },
        { status: "PENDING_REVIEW", _count: { _all: 1 } },
      ]),
    },
  };
  const producerVerification = {
    summaryForProducer: jest.fn().mockResolvedValue({
      state: "PENDING",
      approvedAt: null,
      expiresAt: null,
      missingKinds: [],
    }),
  };
  const service = new ProjectReviewService(
    repo as unknown as ProjectRepository,
    prisma as unknown as PrismaService,
    producerVerification as unknown as ConstructorParameters<
      typeof ProjectReviewService
    >[2],
    () => NOW,
  );
  return { repo, prisma, service, producerVerification };
}

describe("ProjectReviewService.getForAdminReview", () => {
  it("404s when the project does not exist", async () => {
    const { repo, service } = makeDeps();
    repo.findById.mockResolvedValue(null);

    await expect(service.getForAdminReview("nope")).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it("assembles project, producer context, and signals", async () => {
    const { repo, prisma, service } = makeDeps();
    repo.findById.mockResolvedValue(makeProject());

    const view = await service.getForAdminReview("p1");

    expect(view.project.id).toBe("p1");
    expect(view.producer).toEqual(
      expect.objectContaining({
        id: "prod-1",
        companyName: "Nile Films",
        verified: false,
        verificationStatus: "PENDING",
        // Round 4 set 2: the whole business verification, additively.
        entityType: "COMPANY",
        verificationSummary: {
          state: "PENDING",
          approvedAt: null,
          expiresAt: null,
          missingKinds: [],
        },
        phone: "+201000000002",
        fullName: "Producer Two",
        accountAgeDays: 2,
        projectCounts: {
          total: 4,
          published: 2,
          rejected: 1,
          pendingReview: 1,
        },
      }),
    );
    expect(view.signals.producerIsNew).toBe(true);
    expect(view.signals.producerUnverified).toBe(true);
    expect(view.signals.producerHasRejections).toBe(true);
    expect(view.signals.flags).toEqual([
      expect.objectContaining({
        kind: "PAYMENT_REQUEST",
        field: "roles[0].description",
      }),
    ]);
    expect(prisma.project.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { producerId: "prod-1", deletedAt: null },
      }),
    );
  });

  it("treats a producer with no verification row as verificationStatus null", async () => {
    const { repo, prisma, service } = makeDeps();
    repo.findById.mockResolvedValue(makeProject());
    prisma.verification.findFirst.mockResolvedValue(null);

    const view = await service.getForAdminReview("p1");

    expect(view.producer.verificationStatus).toBeNull();
  });

  it("is calm for an established verified producer with a clean listing", async () => {
    const { repo, prisma, service } = makeDeps();
    repo.findById.mockResolvedValue(
      makeProject({
        roles: [
          { ...makeProject().roles[0], description: "Two shooting days." },
        ],
      }),
    );
    prisma.producerProfile.findUnique.mockResolvedValue({
      id: "prod-1",
      companyName: "Nile Films",
      companyType: "PRODUCTION_HOUSE",
      city: "Cairo",
      governorate: "Cairo",
      verified: true,
      user: {
        phone: null,
        fullName: null,
        createdAt: new Date("2025-01-01T00:00:00Z"),
      },
    });
    prisma.verification.findFirst.mockResolvedValue({ status: "APPROVED" });
    prisma.project.groupBy.mockResolvedValue([
      { status: "PUBLISHED", _count: { _all: 5 } },
    ]);

    const view = await service.getForAdminReview("p1");

    expect(view.signals).toEqual({
      flags: [],
      producerIsNew: false,
      producerUnverified: false,
      producerHasRejections: false,
    });
  });
});
