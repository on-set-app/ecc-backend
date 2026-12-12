import type { EventEmitter2 } from "@nestjs/event-emitter";

import type { PrismaService } from "../../infra/prisma/prisma.service";

import { ProducerVerificationService } from "./producer-verification.service";
import { VERIFICATION_LOCK_TX } from "./verification-lock";

// =============================================================================
// Round 4 set 2 — ProducerVerificationService's sweeps against a mocked
// Prisma: the guarded writes that make them safe to race with an approval.
// The rules themselves are covered in producer-verification.policy.spec.ts
// and end to end in test/integration/producer-verification.spec.ts.
// =============================================================================

const NOW = new Date("2026-12-12T10:00:00.000Z");
const days = (n: number): Date => new Date(NOW.getTime() + n * 86_400_000);

function make() {
  const producerProfile = {
    findMany: jest.fn().mockResolvedValue([]),
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
  };
  const prisma = { producerProfile };
  const events = { emitAsync: jest.fn().mockResolvedValue([]) };
  const svc = new ProducerVerificationService(
    prisma as unknown as PrismaService,
    events as unknown as EventEmitter2,
  );
  return { svc, prisma, events };
}

describe("ProducerVerificationService.sweepReminders", () => {
  it("stamps and notifies only the cycle it read", async () => {
    const { svc, prisma, events } = make();
    const expiresAt = days(20);
    prisma.producerProfile.findMany
      .mockResolvedValueOnce([]) // 7-day step
      .mockResolvedValueOnce([
        { id: "p1", userId: "u1", verificationExpiresAt: expiresAt },
      ]);

    expect(await svc.sweepReminders(NOW, 10)).toBe(1);

    expect(prisma.producerProfile.updateMany).toHaveBeenCalledWith({
      where: {
        id: "p1",
        verified: true,
        verificationExpiresAt: expiresAt,
        verificationReminder30SentAt: null,
      },
      data: { verificationReminder30SentAt: NOW },
    });
    expect(events.emitAsync).toHaveBeenCalledWith(
      "producer_verification.expiring",
      expect.objectContaining({ producerId: "p1", daysLeft: 20 }),
    );
  });

  it("sends nothing when a renewal moved the end date after the read", async () => {
    const { svc, prisma, events } = make();
    const stale = days(5);
    prisma.producerProfile.findMany.mockResolvedValueOnce([
      { id: "p1", userId: "u1", verificationExpiresAt: stale },
    ]);
    // The renewal committed in between: the guarded write matches nothing.
    prisma.producerProfile.updateMany.mockResolvedValue({ count: 0 });

    expect(await svc.sweepReminders(NOW, 10)).toBe(0);

    expect(prisma.producerProfile.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.producerProfile.updateMany.mock.calls[0]![0].where).toEqual(
      expect.objectContaining({ verificationExpiresAt: stale }),
    );
    expect(events.emitAsync).not.toHaveBeenCalled();
  });

  it("settles the further reminder on the same cycle only", async () => {
    const { svc, prisma } = make();
    const expiresAt = days(5);
    prisma.producerProfile.findMany.mockResolvedValueOnce([
      { id: "p1", userId: "u1", verificationExpiresAt: expiresAt },
    ]);

    await svc.sweepReminders(NOW, 10);

    expect(prisma.producerProfile.updateMany).toHaveBeenNthCalledWith(2, {
      where: {
        id: "p1",
        verified: true,
        verificationExpiresAt: expiresAt,
        verificationReminder30SentAt: null,
      },
      data: { verificationReminder30SentAt: NOW },
    });
  });
});

function makeLocked() {
  const tx = {
    $executeRaw: jest.fn().mockResolvedValue(1),
    producerProfile: {
      findFirst: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn(),
    },
    talentProfile: { findFirst: jest.fn().mockResolvedValue(null) },
    verification: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const prisma = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    $transaction: jest.fn(
      async (fn: (t: typeof tx) => Promise<unknown>, _options?: unknown) =>
        fn(tx),
    ),
    producerProfile: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const svc = new ProducerVerificationService(
    prisma as unknown as PrismaService,
    { emitAsync: jest.fn() } as unknown as EventEmitter2,
  );
  return { svc, prisma, tx };
}

const unverifiedCompany = {
  id: "p1",
  userId: "u1",
  entityType: "COMPANY",
  verified: false,
  verifiedAt: null,
  verificationExpiresAt: null,
  verifiedEntityType: null,
};

describe("ProducerVerificationService.expireStaleApprovals", () => {
  it("closes, under the user's lock, only approvals that stopped counting", async () => {
    const { svc, prisma, tx } = makeLocked();
    prisma.$queryRaw.mockResolvedValue([{ userId: "u1" }]);
    tx.producerProfile.findFirst.mockResolvedValue(unverifiedCompany);
    const stale = {
      id: "v1",
      kind: "COMMERCIAL_REGISTRY",
      status: "APPROVED",
      createdAt: days(-101),
      reviewedAt: days(-100),
      expiresAt: null,
    };
    const recent = { ...stale, id: "v2", kind: "TAX_ID", reviewedAt: days(-2) };
    const optional = { ...stale, id: "v3", kind: "BUSINESS_LICENSE" };
    tx.verification.findMany.mockResolvedValue([stale, recent, optional]);

    expect(await svc.expireStaleApprovals(NOW, 10)).toBe(1);

    expect(prisma.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      VERIFICATION_LOCK_TX,
    );
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.verification.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.verification.updateMany).toHaveBeenCalledWith({
      where: { id: "v1", status: "APPROVED" },
      data: { status: "EXPIRED", expiresAt: days(-10) },
    });
  });

  it("keeps an end already on the row, and leaves a talent's own ID alone", async () => {
    const { svc, prisma, tx } = makeLocked();
    prisma.$queryRaw.mockResolvedValue([{ userId: "u1" }]);
    tx.producerProfile.findFirst.mockResolvedValue({
      ...unverifiedCompany,
      entityType: "INDIVIDUAL",
    });
    const id = {
      id: "v1",
      kind: "PASSPORT",
      status: "APPROVED",
      createdAt: days(-200),
      reviewedAt: days(-200),
      expiresAt: days(-30),
    };
    tx.verification.findMany.mockResolvedValue([id]);

    await svc.expireStaleApprovals(NOW, 10);
    expect(tx.verification.updateMany).toHaveBeenCalledWith({
      where: { id: "v1", status: "APPROVED" },
      data: { status: "EXPIRED", expiresAt: days(-30) },
    });

    tx.verification.updateMany.mockClear();
    tx.talentProfile.findFirst.mockResolvedValue({ id: "t1" });
    expect(await svc.expireStaleApprovals(NOW, 10)).toBe(0);
    expect(tx.verification.updateMany).not.toHaveBeenCalled();
  });
});

describe("ProducerVerificationService.normaliseEntityTypes", () => {
  it("sets an unverified profile's entityType from its companyType, under the user's lock", async () => {
    const { svc, prisma, tx } = makeLocked();
    prisma.producerProfile.findMany.mockResolvedValue([
      { id: "p1", userId: "u1", companyType: "freelance" },
    ]);
    tx.producerProfile.findFirst.mockResolvedValue({
      ...unverifiedCompany,
      entityType: "INDIVIDUAL",
    });

    expect(await svc.normaliseEntityTypes(10, NOW)).toBe(1);

    expect(prisma.producerProfile.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ deletedAt: null, verified: false }),
        take: 10,
      }),
    );
    expect(prisma.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      VERIFICATION_LOCK_TX,
    );
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.producerProfile.updateMany).toHaveBeenCalledWith({
      where: {
        id: "p1",
        deletedAt: null,
        verified: false,
        companyType: "freelance",
        entityType: { not: "INDIVIDUAL" },
      },
      data: { entityType: "INDIVIDUAL" },
    });
    // The same bookkeeping as the change made in the app.
    expect(tx.producerProfile.findFirst).toHaveBeenCalled();
  });

  it("changes nothing when the profile was fixed (or verified) in between", async () => {
    const { svc, prisma, tx } = makeLocked();
    prisma.producerProfile.findMany.mockResolvedValue([
      { id: "p1", userId: "u1", companyType: "studio" },
    ]);
    tx.producerProfile.updateMany.mockResolvedValue({ count: 0 });

    expect(await svc.normaliseEntityTypes(10, NOW)).toBe(0);
    expect(tx.producerProfile.findFirst).not.toHaveBeenCalled();
  });
});
