import type { EventEmitter2 } from "@nestjs/event-emitter";
import type { Prisma } from "@prisma/client";

import type { PrismaService } from "../../infra/prisma/prisma.service";

import { approvalEndFor } from "./producer-verification.policy";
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
      findUniqueOrThrow: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  // Commits are recorded, so a test can tell what was emitted after one.
  const commits: string[] = [];
  const prisma = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    $transaction: jest.fn(
      async (fn: (t: typeof tx) => Promise<unknown>, _options?: unknown) => {
        const result = await fn(tx);
        commits.push("commit");
        return result;
      },
    ),
    producerProfile: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const events = {
    emitAsync: jest.fn(async (event: string) => {
      commits.push(`emit ${event}`);
      return [];
    }),
  };
  const svc = new ProducerVerificationService(
    prisma as unknown as PrismaService,
    events as unknown as EventEmitter2,
  );
  return { svc, prisma, tx, events, commits };
}

/** The Prisma.Sql fragments a mocked `$queryRaw` tagged template received. */
function sqlFragments(call: unknown[]): Prisma.Sql[] {
  return call
    .slice(1)
    .filter(
      (v): v is Prisma.Sql =>
        typeof v === "object" &&
        v !== null &&
        typeof (v as Prisma.Sql).sql === "string" &&
        Array.isArray((v as Prisma.Sql).values),
    );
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
      kind: "REPRESENTATIVE_ID",
      status: "APPROVED",
      createdAt: days(-101),
      reviewedAt: days(-100),
      expiresAt: null,
    };
    const recent = { ...stale, id: "v2", reviewedAt: days(-2) };
    // Optional kinds never count, so they never go stale: since 2026-12-17
    // that includes the registry and the tax card.
    const optional = ["BUSINESS_LICENSE", "COMMERCIAL_REGISTRY", "TAX_ID"].map(
      (kind, i) => ({ ...stale, id: `v${i + 3}`, kind }),
    );
    tx.verification.findMany.mockResolvedValue([stale, recent, ...optional]);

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
      kind: "NATIONAL_ID",
      status: "APPROVED",
      createdAt: days(-200),
      reviewedAt: days(-200),
      expiresAt: days(-30),
    };
    // A passport is optional for an individual since 2026-12-17.
    const passport = { ...id, id: "v2", kind: "PASSPORT" };
    tx.verification.findMany.mockResolvedValue([id, passport]);

    await svc.expireStaleApprovals(NOW, 10);
    expect(tx.verification.updateMany).toHaveBeenCalledTimes(1);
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

describe("ProducerVerificationService.expireStaleApprovals query", () => {
  it("looks only at the required kinds of each entity type", async () => {
    const { svc, prisma } = makeLocked();
    await svc.expireStaleApprovals(NOW, 10);
    const [requiredKind] = sqlFragments(prisma.$queryRaw.mock.calls[0]!);
    expect(requiredKind!.sql).toContain(`p."entityType"::text = ?`);
    expect(requiredKind!.values).toEqual([
      "COMPANY",
      "REPRESENTATIVE_ID",
      "INDIVIDUAL",
      "NATIONAL_ID",
    ]);
  });
});

describe("ProducerVerificationService.grantCompletedSets", () => {
  const repId = {
    id: "v1",
    kind: "REPRESENTATIVE_ID",
    status: "APPROVED",
    createdAt: days(-10),
    reviewedAt: days(-9),
  };

  it("grants, under the user's lock, a producer whose required ID already counts, and sends the approval notice after the commit", async () => {
    const { svc, prisma, tx, events, commits } = makeLocked();
    prisma.$queryRaw.mockResolvedValue([{ userId: "u1" }]);
    tx.producerProfile.findFirst.mockResolvedValue(unverifiedCompany);
    tx.verification.findMany.mockResolvedValue([
      repId,
      { ...repId, id: "v2", kind: "COMMERCIAL_REGISTRY", status: "PENDING" },
      { ...repId, id: "v3", kind: "TAX_ID", status: "PENDING" },
    ]);
    tx.verification.findUniqueOrThrow.mockResolvedValue({
      id: "v1",
      kind: "REPRESENTATIVE_ID",
    });

    expect(await svc.grantCompletedSets(NOW, 10)).toBe(1);

    expect(prisma.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      VERIFICATION_LOCK_TX,
    );
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.producerProfile.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: "u1", deletedAt: null, verified: false },
      }),
    );
    expect(tx.producerProfile.update).toHaveBeenCalledWith({
      where: { id: "p1" },
      data: expect.objectContaining({
        verified: true,
        verifiedAt: NOW,
        verificationExpiresAt: approvalEndFor(NOW),
        verifiedEntityType: "COMPANY",
      }),
    });
    // Only the ID row is a case row; the optional documents stay as they are.
    expect(tx.verification.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["v1"] } },
      data: { expiresAt: approvalEndFor(NOW) },
    });
    // The notice of an approval that grants: no `incomplete`.
    expect(events.emitAsync).toHaveBeenCalledTimes(1);
    expect(events.emitAsync).toHaveBeenCalledWith("verification.approved", {
      verificationId: "v1",
      recipientUserId: "u1",
      kind: "REPRESENTATIVE_ID",
      filedAs: "PRODUCER",
    });
    expect(commits).toEqual(["commit", "emit verification.approved"]);
  });

  it("grants nothing, and sends nothing, when the policy does not grant", async () => {
    const { svc, prisma, tx, events } = makeLocked();
    prisma.$queryRaw.mockResolvedValue([{ userId: "u1" }]);
    // An individual with an approved passport only (optional since 2026-12-17).
    tx.producerProfile.findFirst.mockResolvedValue({
      ...unverifiedCompany,
      entityType: "INDIVIDUAL",
    });
    tx.verification.findMany.mockResolvedValue([
      { ...repId, kind: "PASSPORT" },
    ]);

    expect(await svc.grantCompletedSets(NOW, 10)).toBe(0);
    expect(tx.producerProfile.update).not.toHaveBeenCalled();
    expect(tx.verification.updateMany).not.toHaveBeenCalled();
    expect(events.emitAsync).not.toHaveBeenCalled();
  });

  it("leaves a producer verified (or deleted) since the read alone", async () => {
    const { svc, prisma, tx, events } = makeLocked();
    prisma.$queryRaw.mockResolvedValue([{ userId: "u1" }]);
    tx.producerProfile.findFirst.mockResolvedValue(null);

    expect(await svc.grantCompletedSets(NOW, 10)).toBe(0);
    expect(tx.verification.findMany).not.toHaveBeenCalled();
    expect(tx.producerProfile.update).not.toHaveBeenCalled();
    expect(events.emitAsync).not.toHaveBeenCalled();
  });

  it("reads unverified producers with an approval of each required kind that counts toward a grant, bounded", async () => {
    const { svc, prisma } = makeLocked();
    await svc.grantCompletedSets(NOW, 7);
    const call = prisma.$queryRaw.mock.calls[0]!;
    const text = (call[0] as readonly string[]).join("?");
    expect(text).toContain(`p."deletedAt" IS NULL`);
    expect(text).toContain(`p."verified" = false`);
    expect(call.at(-1)).toBe(7);
    const [complete] = sqlFragments(call);
    // Fresh (filed after the cycle start) and decided in the last 90 days.
    expect(complete!.sql).toContain(
      `(p."verifiedAt" IS NULL OR v."createdAt" > p."verifiedAt")`,
    );
    expect(complete!.sql).toContain(
      `COALESCE(v."reviewedAt", v."createdAt") >= ?`,
    );
    expect(complete!.values).toContainEqual(days(-90));
    // From PRODUCER_REQUIRED_KINDS: never an optional kind.
    expect(complete!.values).toEqual(
      expect.arrayContaining(["REPRESENTATIVE_ID", "NATIONAL_ID"]),
    );
    for (const optional of ["COMMERCIAL_REGISTRY", "TAX_ID"]) {
      expect(complete!.values).not.toContain(optional);
    }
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
