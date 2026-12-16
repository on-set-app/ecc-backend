import { ConflictError, NotFoundError } from "../../../common/errors/app-error";
import { SuspensionInvalidTransitionError } from "../../../common/errors/domain-errors";
import type { PrincipalStatusService } from "../../../infra/principal/principal-status.service";
import type { PrismaService } from "../../../infra/prisma/prisma.service";
import type { ProducerVerificationService } from "../../verification/producer-verification.service";

import { AdminUserDetail } from "@shared";

import { AdminUsersService } from "./admin-users.service";

const NOW = new Date("2026-08-21T12:00:00Z");

function userRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "u-talent",
    role: "TALENT",
    phone: "+201000000010",
    email: null,
    fullName: "Sara Test",
    createdAt: NOW,
    deletedAt: null,
    suspendedAt: null,
    suspendedBy: null,
    suspensionReason: null,
    talentProfile: {
      id: "tp1",
      displayName: "Sara",
      stageName: null,
      slug: "sara",
      city: "Cairo",
      governorate: "Cairo",
      categories: ["ACTOR"],
      dob: new Date("2000-01-01T00:00:00Z"),
      deletedAt: null,
    },
    producerProfile: null,
    ...overrides,
  };
}

function producerRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "pp1",
    companyName: "Nile Films",
    companyType: "studio",
    city: "Cairo",
    governorate: "Cairo",
    verified: false,
    canSearchTalent: true,
    firstProjectApprovedAt: null,
    ratingAvg: 4.5,
    ratingCount: 2,
    deletedAt: null,
    hiddenAt: null,
    hiddenReason: null,
    hiddenBy: null,
    entityType: "COMPANY",
    accountGroup: "PRODUCTION_COMPANY",
    accountTypeKey: "MEDIA_PRODUCTION_HOUSE",
    contactName: "Mona Adel",
    jobTitle: "Casting director",
    about: "We make films.",
    socialLinks: [],
    ...overrides,
  };
}

function mediaRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "media-1",
    talentId: "tp1",
    kind: "IMAGE",
    url: "https://cdn.test/headshot.jpg",
    thumbUrl: "https://cdn.test/headshot-thumb.jpg",
    durationMs: null,
    sizeBytes: 23_765,
    mimeType: "image/jpeg",
    isPrimary: true,
    isShowreel: false,
    position: 0,
    dialect: null,
    shotType: "HEADSHOT",
    capturedAt: null,
    createdAt: NOW,
    deletedAt: null,
    ...overrides,
  };
}

function makePrisma() {
  return {
    user: {
      findMany: jest.fn().mockResolvedValue([userRow()]),
      count: jest.fn().mockResolvedValue(1),
      findUnique: jest.fn().mockResolvedValue(userRow()),
      findFirst: jest.fn().mockResolvedValue(userRow()),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    verification: {
      findFirst: jest.fn().mockResolvedValue({ status: "APPROVED" }),
      findMany: jest.fn().mockResolvedValue([]),
    },
    project: {
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([]),
    },
    application: {
      count: jest.fn().mockResolvedValue(3),
      findMany: jest.fn().mockResolvedValue([
        {
          id: "a1",
          status: "APPLIED",
          createdAt: NOW,
          role: { title: "Lead", project: { id: "p1", title: "Feature" } },
        },
      ]),
    },
    booking: {
      count: jest.fn().mockResolvedValue(1),
      findMany: jest.fn().mockResolvedValue([
        {
          id: "b1",
          status: "ACCEPTED",
          issuedAt: NOW,
          role: { title: "Lead", project: { id: "p1", title: "Feature" } },
          producer: { companyName: "Nile Films" },
          talent: { displayName: "Sara" },
        },
      ]),
    },
    rating: { count: jest.fn().mockResolvedValue(2) },
    mediaAsset: { findMany: jest.fn().mockResolvedValue([mediaRow()]) },
    report: {
      count: jest.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(4),
      findMany: jest.fn().mockResolvedValue([]),
    },
    talentProfile: { findUnique: jest.fn() },
    producerProfile: { findUnique: jest.fn() },
    message: { findUnique: jest.fn() },
  };
}

const PENDING_SUMMARY = {
  state: "PENDING" as const,
  approvedAt: null,
  expiresAt: null,
  missingKinds: ["TAX_ID" as const],
};

function makeService(prisma = makePrisma()) {
  const principals = { invalidate: jest.fn().mockResolvedValue(undefined) };
  const producerVerification = {
    summaryForProducer: jest.fn().mockResolvedValue(PENDING_SUMMARY),
  };
  return {
    prisma,
    principals,
    producerVerification,
    service: new AdminUsersService(
      prisma as unknown as PrismaService,
      principals as unknown as PrincipalStatusService,
      producerVerification as unknown as ProducerVerificationService,
    ),
  };
}

describe("AdminUsersService.list", () => {
  const page1 = { page: 1, pageSize: 20 } as const;

  it("without a query lists everyone newest-first with a total", async () => {
    const { prisma, service } = makeService();

    const result = await service.list(page1);

    const args = prisma.user.findMany.mock.calls[0][0];
    expect(args.where).toEqual({});
    expect(args.orderBy).toEqual({ createdAt: "desc" });
    expect(args.skip).toBe(0);
    expect(args.take).toBe(20);
    expect(prisma.user.count).toHaveBeenCalledWith({ where: {} });
    expect(result).toEqual(
      expect.objectContaining({ total: 1, page: 1, pageSize: 20 }),
    );
    expect(result.items[0]).toEqual(
      expect.objectContaining({ id: "u-talent" }),
    );
  });

  it("pages with an offset and keeps the role filter on every page", async () => {
    const { prisma, service } = makeService();

    await service.list({ page: 3, pageSize: 10, role: "PRODUCER" });

    const args = prisma.user.findMany.mock.calls[0][0];
    expect(args.skip).toBe(20);
    expect(args.take).toBe(10);
    expect(args.where).toEqual({ role: "PRODUCER" });
    expect(prisma.user.count).toHaveBeenCalledWith({
      where: { role: "PRODUCER" },
    });
  });

  it("normalizes a local Egyptian phone to E.164 and matches phone/email/name/company", async () => {
    const { prisma, service } = makeService();

    const result = await service.list({ ...page1, q: "01000000010" });

    const where = prisma.user.findMany.mock.calls[0][0].where;
    expect(JSON.stringify(where)).toContain("+201000000010");
    expect(result.items[0]).toEqual(
      expect.objectContaining({
        id: "u-talent",
        role: "TALENT",
        displayName: "Sara",
        phone: "+201000000010",
        suspendedAt: null,
      }),
    );
  });

  it("escapes LIKE wildcards so % and _ match literally", async () => {
    const { prisma, service } = makeService();

    await service.list({ ...page1, q: "50%_off" });

    const where = JSON.stringify(prisma.user.findMany.mock.calls[0][0].where);
    expect(where).toContain(JSON.stringify("50\\%\\_off"));
  });

  it("filters to accounts with a moderation-hidden profile", async () => {
    const { prisma, service } = makeService();

    await service.list({ ...page1, hidden: "true" });

    const where = JSON.stringify(prisma.user.findMany.mock.calls[0][0].where);
    expect(where).toContain('"hiddenAt":{"not":null}');
  });

  it("treats an exact id as a match too", async () => {
    const { prisma, service } = makeService();

    await service.list({ ...page1, q: "u-talent" });

    const where = prisma.user.findMany.mock.calls[0][0].where;
    expect(JSON.stringify(where)).toContain('"id":"u-talent"');
  });

  it("resolves verification status for the whole page in one query, not one per row", async () => {
    const prisma = makePrisma();
    prisma.user.findMany.mockResolvedValue([
      userRow({ id: "u-1" }),
      userRow({ id: "u-2" }),
      userRow({
        id: "u-3",
        talentProfile: null,
        producerProfile: producerRow({ verified: true }),
      }),
    ]);
    prisma.user.count.mockResolvedValue(3);
    prisma.verification.findMany.mockResolvedValue([
      { userId: "u-1", status: "APPROVED", createdAt: NOW },
      { userId: "u-2", status: "REJECTED", createdAt: NOW },
    ]);
    const { service } = makeService(prisma);

    const result = await service.list(page1);

    // One batched read for the page; the per-row fallback must never fire.
    expect(prisma.verification.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.verification.findMany.mock.calls[0][0].where).toEqual({
      userId: { in: ["u-1", "u-2"] },
    });
    expect(prisma.verification.findFirst).not.toHaveBeenCalled();
    expect(result.items.map((i) => i.verified)).toEqual([true, false, true]);
  });

  it("a talent with no verification on file is not verified", async () => {
    const prisma = makePrisma();
    prisma.verification.findMany.mockResolvedValue([]);
    const { service } = makeService(prisma);

    const result = await service.list(page1);

    expect(result.items[0]!.verified).toBe(false);
    expect(prisma.verification.findFirst).not.toHaveBeenCalled();
  });
});

describe("AdminUsersService.getDetail", () => {
  it("404s for an unknown user", async () => {
    const { prisma, service } = makeService();
    prisma.user.findUnique.mockResolvedValue(null);

    await expect(service.getDetail("nope")).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it("assembles identity, talent profile, counts and recent activity", async () => {
    const { service } = makeService();

    const detail = await service.getDetail("u-talent");

    expect(detail.user.displayName).toBe("Sara");
    expect(detail.user.verified).toBe(true);
    expect(detail.talentProfile?.slug).toBe("sara");
    expect(detail.producerProfile).toBeNull();
    expect(detail.latestVerificationStatus).toBe("APPROVED");
    expect(detail.counts).toEqual({
      projects: 0,
      applications: 3,
      bookings: 1,
      ratingsReceived: 2,
      reportsFiled: 1,
      reportsReceived: 4,
    });
    expect(detail.recent.applications[0]).toEqual({
      id: "a1",
      status: "APPLIED",
      roleTitle: "Lead",
      projectId: "p1",
      projectTitle: "Feature",
      createdAt: NOW.toISOString(),
    });
    expect(detail.recent.bookings[0]).toEqual(
      expect.objectContaining({ id: "b1", counterpart: "Nile Films" }),
    );
  });

  it("returns the talent gallery in position order, active assets only", async () => {
    const { prisma, service } = makeService();

    const detail = await service.getDetail("u-talent");

    expect(prisma.mediaAsset.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { talentId: "tp1", deletedAt: null },
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
      }),
    );
    expect(detail.media).toEqual([
      expect.objectContaining({
        id: "media-1",
        kind: "IMAGE",
        url: "https://cdn.test/headshot.jpg",
        thumbUrl: "https://cdn.test/headshot-thumb.jpg",
        isPrimary: true,
        shotType: "HEADSHOT",
      }),
    ]);
  });

  it("a user with no talent profile has an empty gallery and is never queried for one", async () => {
    const { prisma, service } = makeService();
    prisma.user.findUnique.mockResolvedValue(
      userRow({
        role: "PRODUCER",
        talentProfile: null,
        producerProfile: producerRow(),
      }),
    );

    const detail = await service.getDetail("u-producer");

    expect(detail.media).toEqual([]);
    expect(prisma.mediaAsset.findMany).not.toHaveBeenCalled();
  });

  it("a producer reads verified from the profile flag and counts projects", async () => {
    const prisma = makePrisma();
    prisma.user.findUnique.mockResolvedValue(
      userRow({
        id: "u-prod",
        role: "PRODUCER",
        talentProfile: null,
        producerProfile: {
          id: "pp1",
          companyName: "Nile Films",
          companyType: "studio",
          city: "Cairo",
          governorate: "Cairo",
          verified: false,
          canSearchTalent: true,
          firstProjectApprovedAt: null,
          ratingAvg: 4.5,
          ratingCount: 2,
          deletedAt: null,
        },
      }),
    );
    prisma.verification.findFirst.mockResolvedValue(null);
    prisma.project.count.mockResolvedValue(7);
    const { service } = makeService(prisma);

    const detail = await service.getDetail("u-prod");

    expect(detail.user.displayName).toBe("Nile Films");
    expect(detail.user.verified).toBe(false);
    expect(detail.producerProfile?.canSearchTalent).toBe(true);
    expect(detail.counts.projects).toBe(7);
  });

  it("round 4 set 3: a producer shows entity type, verification summary and account facts", async () => {
    const { prisma, producerVerification, service } = makeService();
    prisma.user.findUnique.mockResolvedValue(
      userRow({
        id: "u-prod",
        role: "PRODUCER",
        talentProfile: null,
        producerProfile: producerRow({
          socialLinks: [
            { platform: "LINKEDIN", url: "https://linkedin.com/company/nile" },
          ],
        }),
      }),
    );

    const detail = await service.getDetail("u-prod");

    expect(producerVerification.summaryForProducer).toHaveBeenCalledWith("pp1");
    expect(detail.producerProfile).toMatchObject({
      entityType: "COMPANY",
      verificationSummary: PENDING_SUMMARY,
      accountGroup: "PRODUCTION_COMPANY",
      accountTypeKey: "MEDIA_PRODUCTION_HOUSE",
      contactName: "Mona Adel",
      jobTitle: "Casting director",
      about: "We make films.",
      socialLinks: [
        { platform: "LINKEDIN", url: "https://linkedin.com/company/nile" },
      ],
    });
    expect(AdminUserDetail.parse(detail)).toBeTruthy();
  });

  it("round 4 set 3: a talent never asks for a producer verification summary", async () => {
    const { prisma, producerVerification, service } = makeService();
    prisma.user.findUnique.mockResolvedValue(userRow());

    await service.getDetail("u1");

    expect(producerVerification.summaryForProducer).not.toHaveBeenCalled();
  });
});

describe("AdminUsersService.resolveSubject", () => {
  it("maps a TALENT_PROFILE subject to its user", async () => {
    const { prisma, service } = makeService();
    prisma.talentProfile.findUnique.mockResolvedValue({ userId: "u-talent" });

    const summary = await service.resolveSubject({
      subjectType: "TALENT_PROFILE",
      subjectId: "tp1",
    });

    expect(summary.id).toBe("u-talent");
  });

  it("maps a PROJECT subject to the producer user", async () => {
    const { prisma, service } = makeService();
    prisma.project.findMany.mockResolvedValue([
      { producer: { userId: "u-prod" } },
    ]);
    prisma.user.findUnique.mockResolvedValue(userRow({ id: "u-prod" }));

    const summary = await service.resolveSubject({
      subjectType: "PROJECT",
      subjectId: "p1",
    });

    expect(summary.id).toBe("u-prod");
  });

  it("404s when the subject does not exist", async () => {
    const { prisma, service } = makeService();
    prisma.producerProfile.findUnique.mockResolvedValue(null);

    await expect(
      service.resolveSubject({
        subjectType: "PRODUCER_PROFILE",
        subjectId: "ghost",
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("AdminUsersService.suspend / unsuspend", () => {
  it("suspends an active non-admin with reason, actor and timestamp", async () => {
    const { prisma, service } = makeService();

    prisma.user.findUnique
      .mockResolvedValueOnce(userRow())
      .mockResolvedValueOnce(
        userRow({
          suspendedAt: NOW,
          suspendedBy: "adm-1",
          suspensionReason: "Payment scam",
        }),
      );

    const summary = await service.suspend("u-talent", "adm-1", {
      reason: "Payment scam",
    });

    const call = prisma.user.updateMany.mock.calls[0][0];
    expect(call.where).toEqual({ id: "u-talent", suspendedAt: null });
    expect(call.data).toEqual({
      suspendedAt: expect.any(Date),
      suspendedBy: "adm-1",
      suspensionReason: "Payment scam",
    });
    expect(summary.suspendedAt).toBe(NOW.toISOString());
    expect(summary.suspensionReason).toBe("Payment scam");
  });

  it("refuses to suspend an admin account", async () => {
    const { prisma, service } = makeService();
    prisma.user.findUnique.mockResolvedValue(userRow({ role: "ADMIN" }));

    await expect(
      service.suspend("u-talent", "adm-1", { reason: "x" }),
    ).rejects.toBeInstanceOf(SuspensionInvalidTransitionError);
    expect(prisma.user.updateMany).not.toHaveBeenCalled();
  });

  it("refuses to suspend when another admin won the race (conditional write hit 0 rows)", async () => {
    const { prisma, service } = makeService();
    prisma.user.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      service.suspend("u-talent", "adm-1", { reason: "x" }),
    ).rejects.toBeInstanceOf(SuspensionInvalidTransitionError);
  });

  it("refuses to suspend an already-suspended account", async () => {
    const { prisma, service } = makeService();
    prisma.user.findUnique.mockResolvedValue(
      userRow({ suspendedAt: NOW, suspensionReason: "old" }),
    );

    await expect(
      service.suspend("u-talent", "adm-1", { reason: "x" }),
    ).rejects.toBeInstanceOf(SuspensionInvalidTransitionError);
  });

  it("404s for an unknown user", async () => {
    const { prisma, service } = makeService();
    prisma.user.findUnique.mockResolvedValue(null);

    await expect(
      service.suspend("ghost", "adm-1", { reason: "x" }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("unsuspends a suspended account and clears the fields", async () => {
    const { prisma, service } = makeService();
    prisma.user.findUnique.mockResolvedValue(
      userRow({ suspendedAt: NOW, suspensionReason: "old" }),
    );

    prisma.user.findUnique
      .mockResolvedValueOnce(
        userRow({ suspendedAt: NOW, suspensionReason: "old" }),
      )
      .mockResolvedValueOnce(userRow());

    const summary = await service.unsuspend("u-talent");

    const call = prisma.user.updateMany.mock.calls[0][0];
    expect(call.where).toEqual({ id: "u-talent", suspendedAt: { not: null } });
    expect(call.data).toEqual({
      suspendedAt: null,
      suspendedBy: null,
      suspensionReason: null,
    });
    expect(summary.suspendedAt).toBeNull();
  });

  it("refuses to unsuspend an account that is not suspended", async () => {
    const { service } = makeService();

    await expect(service.unsuspend("u-talent")).rejects.toBeInstanceOf(
      SuspensionInvalidTransitionError,
    );
  });

  it("suspend and unsuspend both bust the cached principal status", async () => {
    const { prisma, principals, service } = makeService();
    prisma.user.findUnique.mockResolvedValue(userRow({ suspendedAt: null }));
    await service.suspend("u1", "adm", {
      reason: "Off-platform payment requests",
    });
    expect(principals.invalidate).toHaveBeenCalledWith("u1");

    principals.invalidate.mockClear();
    prisma.user.findUnique.mockResolvedValue(userRow({ suspendedAt: NOW }));
    await service.unsuspend("u1");
    expect(principals.invalidate).toHaveBeenCalledWith("u1");
  });
});

describe("AdminUsersService.restore (decision H — undo a self-delete)", () => {
  const LOCKED_AT = new Date("2026-09-15T10:00:00Z");

  function makeRestorePrisma(deletedAt: Date | null) {
    const prisma = makePrisma() as ReturnType<typeof makePrisma> & {
      talentProfile: { updateMany: jest.Mock };
      producerProfile: { updateMany: jest.Mock };
      $transaction: jest.Mock;
    };
    prisma.user.findUnique
      .mockResolvedValueOnce(userRow({ deletedAt }))
      .mockResolvedValue(userRow({ deletedAt: null }));
    prisma.talentProfile.updateMany = jest.fn().mockResolvedValue({ count: 1 });
    prisma.producerProfile.updateMany = jest
      .fn()
      .mockResolvedValue({ count: 0 });
    prisma.$transaction = jest
      .fn()
      .mockResolvedValue([{ count: 1 }, { count: 1 }, { count: 0 }]);
    return prisma;
  }

  it("clears deletedAt on the user and only the profiles locked at the same instant", async () => {
    const prisma = makeRestorePrisma(LOCKED_AT);
    const { principals, service } = makeService(prisma);

    const summary = await service.restore("u1");

    expect(prisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: "u1", deletedAt: LOCKED_AT },
      data: { deletedAt: null },
    });
    // QA 2026-11-02: self-delete forced visibility HIDDEN; restore resets it.
    expect(prisma.talentProfile.updateMany).toHaveBeenCalledWith({
      where: { userId: "u1", deletedAt: LOCKED_AT },
      data: { deletedAt: null, visibility: "PUBLIC" },
    });
    expect(prisma.producerProfile.updateMany).toHaveBeenCalledWith({
      where: { userId: "u1", deletedAt: LOCKED_AT },
      data: { deletedAt: null },
    });
    expect(principals.invalidate).toHaveBeenCalledWith("u1");
    expect(summary.deletedAt).toBeNull();
  });

  it("refuses with 409 when the account is not deleted", async () => {
    const prisma = makeRestorePrisma(null);
    const { service } = makeService(prisma);
    await expect(service.restore("u1")).rejects.toBeInstanceOf(ConflictError);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("refuses with 409 when someone else restored it first (conditional write lost)", async () => {
    const prisma = makeRestorePrisma(LOCKED_AT);
    prisma.$transaction.mockResolvedValue([
      { count: 0 },
      { count: 0 },
      { count: 0 },
    ]);
    const { service } = makeService(prisma);
    await expect(service.restore("u1")).rejects.toBeInstanceOf(ConflictError);
  });
});
