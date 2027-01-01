import { LEGAL_DOC_VERSIONS } from "@shared";

import { NotFoundError } from "../../common/errors/app-error";
import {
  AccountSuspendedError,
  ConsentVersionUnknownError,
} from "../../common/errors/domain-errors";
import type { PrincipalStatusService } from "../../infra/principal/principal-status.service";
import type { PrismaService } from "../../infra/prisma/prisma.service";
import type { AppleRevocationService } from "../auth/apple/apple-revocation.service";
import { GuardianMinors } from "../guardian/guardian-minors";

import { UsersService } from "./users.service";

type PrismaMock = {
  user: { findUnique: jest.Mock; update: jest.Mock; updateMany: jest.Mock };
  userConsent: { createMany: jest.Mock };
  talentProfile: { updateMany: jest.Mock };
  producerProfile: { updateMany: jest.Mock };
  refreshToken: { updateMany: jest.Mock };
  booking: { findMany: jest.Mock; updateMany: jest.Mock };
  bookingAttention: { createMany: jest.Mock };
  thread: { updateMany: jest.Mock };
  project: { findMany: jest.Mock; updateMany: jest.Mock };
  role: { updateMany: jest.Mock };
  application: { findMany: jest.Mock; updateMany: jest.Mock };
  $transaction: jest.Mock;
};

const principals = { invalidate: jest.fn().mockResolvedValue(undefined) };
const PRINCIPALS = principals as unknown as PrincipalStatusService;
const APPLE = { revokeForUser: jest.fn() };

function makePrisma(): PrismaMock {
  const prisma: PrismaMock = {
    user: {
      findUnique: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    userConsent: { createMany: jest.fn().mockResolvedValue({ count: 0 }) },
    talentProfile: { updateMany: jest.fn() },
    producerProfile: { updateMany: jest.fn() },
    refreshToken: { updateMany: jest.fn() },
    booking: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn(),
    },
    bookingAttention: { createMany: jest.fn() },
    thread: { updateMany: jest.fn() },
    project: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn(),
    },
    role: { updateMany: jest.fn() },
    application: {
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn(),
    },
    // Interactive transaction: run the callback against the same mock.
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(
    (fn: (tx: PrismaMock) => Promise<unknown>) => fn(prisma),
  );
  return prisma;
}

describe("UsersService.recordConsent", () => {
  it("appends one row per accepted document with the client-declared locale", async () => {
    const prisma = makePrisma();
    const svc = new UsersService(
      prisma as unknown as PrismaService,
      PRINCIPALS,
      GuardianMinors.fixed(false),
      APPLE as unknown as AppleRevocationService,
    );

    await svc.recordConsent(
      "u1",
      [
        { doc: "TERMS", version: LEGAL_DOC_VERSIONS.TERMS },
        { doc: "PRIVACY", version: LEGAL_DOC_VERSIONS.PRIVACY },
      ],
      "en",
    );

    expect(prisma.userConsent.createMany).toHaveBeenCalledWith({
      data: [
        {
          userId: "u1",
          doc: "TERMS",
          version: LEGAL_DOC_VERSIONS.TERMS,
          locale: "en",
        },
        {
          userId: "u1",
          doc: "PRIVACY",
          version: LEGAL_DOC_VERSIONS.PRIVACY,
          locale: "en",
        },
      ],
    });
  });

  it("rejects unknown versions before writing anything", async () => {
    const prisma = makePrisma();
    const svc = new UsersService(
      prisma as unknown as PrismaService,
      PRINCIPALS,
      GuardianMinors.fixed(false),
      APPLE as unknown as AppleRevocationService,
    );

    await expect(
      svc.recordConsent(
        "u1",
        [
          { doc: "TERMS", version: LEGAL_DOC_VERSIONS.TERMS },
          { doc: "PRIVACY", version: "v99-forged" },
        ],
        "ar",
      ),
    ).rejects.toBeInstanceOf(ConsentVersionUnknownError);

    expect(prisma.userConsent.createMany).not.toHaveBeenCalled();
  });
});

describe("UsersService.softDeleteAccount", () => {
  it("locks the user, hides the profiles, revokes sessions and puts activity on hold in one transaction", async () => {
    const prisma = makePrisma();
    prisma.user.findUnique.mockResolvedValue({
      id: "u1",
      deletedAt: null,
      suspendedAt: null,
      talentProfile: { id: "t1" },
      producerProfile: null,
    });

    const svc = new UsersService(
      prisma as unknown as PrismaService,
      PRINCIPALS,
      GuardianMinors.fixed(false),
      APPLE as unknown as AppleRevocationService,
    );
    const { deletedAt } = await svc.softDeleteAccount("u1");

    expect(prisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: "u1", deletedAt: null },
      data: { deletedAt },
    });
    // One statement per visibility, each remembering its own.
    expect(prisma.talentProfile.updateMany).toHaveBeenCalledTimes(3);
    for (const [visibility] of [
      ["PUBLIC"],
      ["APPLICATIONS_ONLY"],
      ["HIDDEN"],
    ]) {
      expect(prisma.talentProfile.updateMany).toHaveBeenCalledWith({
        where: { userId: "u1", deletedAt: null, visibility },
        data: {
          deletedAt,
          visibility: "HIDDEN",
          heldFromVisibility: visibility,
        },
      });
    }
    expect(prisma.producerProfile.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    // The hold, stamped with the lock's instant (nothing withdrawn).
    expect(prisma.booking.updateMany).toHaveBeenCalledWith({
      where: { status: "ISSUED", heldAt: null, OR: [{ talentId: "t1" }] },
      data: { heldAt: deletedAt },
    });
    expect(prisma.application.updateMany).toHaveBeenCalledWith({
      where: {
        talentId: "t1",
        status: { in: ["SUBMITTED", "SHORTLISTED"] },
        heldAt: null,
      },
      data: { heldAt: deletedAt },
    });
    // The lock must bite on the next request, not when the token expires.
    expect(principals.invalidate).toHaveBeenCalledWith("u1");
    // Sign in with Apple disconnect, after the commit.
    expect(APPLE.revokeForUser).toHaveBeenCalledWith("u1");
    expect(APPLE.revokeForUser.mock.invocationCallOrder[0]).toBeGreaterThan(
      prisma.$transaction.mock.invocationCallOrder[0],
    );
  });

  it("answers NotFound when a racing delete locked it first", async () => {
    const prisma = makePrisma();
    prisma.user.findUnique.mockResolvedValue({
      id: "u1",
      deletedAt: null,
      suspendedAt: null,
      talentProfile: null,
      producerProfile: null,
    });
    prisma.user.updateMany.mockResolvedValue({ count: 0 });
    const svc = new UsersService(
      prisma as unknown as PrismaService,
      PRINCIPALS,
      GuardianMinors.fixed(false),
      APPLE as unknown as AppleRevocationService,
    );
    await expect(svc.softDeleteAccount("u1")).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(prisma.talentProfile.updateMany).not.toHaveBeenCalled();
  });

  it("revokes nothing for an account it does not delete", async () => {
    APPLE.revokeForUser.mockClear();
    const prisma = makePrisma();
    prisma.user.findUnique.mockResolvedValue(null);
    const svc = new UsersService(
      prisma as unknown as PrismaService,
      PRINCIPALS,
      GuardianMinors.fixed(false),
      APPLE as unknown as AppleRevocationService,
    );
    await expect(svc.softDeleteAccount("u1")).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(APPLE.revokeForUser).not.toHaveBeenCalled();
  });

  it("throws NotFound when user does not exist", async () => {
    const prisma = makePrisma();
    prisma.user.findUnique.mockResolvedValue(null);
    const svc = new UsersService(
      prisma as unknown as PrismaService,
      PRINCIPALS,
      GuardianMinors.fixed(false),
      APPLE as unknown as AppleRevocationService,
    );
    await expect(svc.softDeleteAccount("u1")).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it("throws NotFound when user already deleted", async () => {
    const prisma = makePrisma();
    prisma.user.findUnique.mockResolvedValue({
      id: "u1",
      deletedAt: new Date(),
    });
    const svc = new UsersService(
      prisma as unknown as PrismaService,
      PRINCIPALS,
      GuardianMinors.fixed(false),
      APPLE as unknown as AppleRevocationService,
    );
    await expect(svc.softDeleteAccount("u1")).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe("UsersService.softDeleteAccount — suspension (QA 2026-11-02)", () => {
  it("refuses a suspended account and writes nothing", async () => {
    const prisma = makePrisma();
    prisma.user.findUnique.mockResolvedValue({
      id: "u1",
      deletedAt: null,
      suspendedAt: new Date(),
    });
    const svc = new UsersService(
      prisma as unknown as PrismaService,
      PRINCIPALS,
      GuardianMinors.fixed(false),
      APPLE as unknown as AppleRevocationService,
    );
    await expect(svc.softDeleteAccount("u1")).rejects.toBeInstanceOf(
      AccountSuspendedError,
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe("UsersService.setFullName", () => {
  it("stores the (already sanitised) name on the user", async () => {
    const prisma = makePrisma();
    const svc = new UsersService(
      prisma as unknown as PrismaService,
      PRINCIPALS,
      GuardianMinors.fixed(false),
      APPLE as unknown as AppleRevocationService,
    );

    await svc.setFullName("u1", "Mona Zaki");

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "u1" },
      data: { fullName: "Mona Zaki" },
    });
  });
});
