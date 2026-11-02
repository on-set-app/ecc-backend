import { LEGAL_DOC_VERSIONS } from "@shared";

import {
  AccountLockedError,
  AdminAuthRequiredError,
  ConsentVersionUnknownError,
} from "../../common/errors/domain-errors";
import type { PrismaService } from "../../infra/prisma/prisma.service";
import type { UsersService } from "../users/users.service";

import { AuthService } from "./auth.service";
import type { OtpService } from "./otp/otp.service";
import type { TokenService } from "./tokens/token.service";

// =============================================================================
// AuthService spec — ON-SET Phase 3 signup/consent path on OTP verify +
// accountType on role confirm. Login (no signup block) must stay
// byte-identical to the pre-Phase-3 behavior.
// =============================================================================

const PAIR = { accessToken: "a", refreshToken: "r", expiresIn: 900 };

function makeUser(overrides: Record<string, unknown> = {}) {
  return {
    id: "user-1",
    phone: "+201000000001",
    role: "TALENT",
    roleConfirmedAt: null,
    accountType: null,
    fullName: null,
    locale: "ar",
    deletedAt: null,
    ...overrides,
  };
}

function makeDeps() {
  const prisma = {
    user: {
      findUnique: jest.fn().mockResolvedValue(makeUser()),
      create: jest.fn().mockResolvedValue(makeUser()),
      update: jest
        .fn()
        .mockImplementation(({ data }) => Promise.resolve(makeUser(data))),
      findUniqueOrThrow: jest.fn(),
    },
  };
  const otp = {
    request: jest.fn(),
    verify: jest.fn().mockResolvedValue(undefined),
  };
  const tokens = {
    issuePair: jest.fn().mockResolvedValue(PAIR),
    revokeAllForUser: jest.fn().mockResolvedValue(undefined),
    rotate: jest.fn(),
  };
  const users = { recordConsent: jest.fn().mockResolvedValue(undefined) };
  const service = new AuthService(
    prisma as unknown as PrismaService,
    otp as unknown as OtpService,
    tokens as unknown as TokenService,
    users as unknown as UsersService,
  );
  return { prisma, otp, tokens, users, service };
}

const SIGNUP = {
  fullName: "Sara Test",
  consent: {
    termsVersion: LEGAL_DOC_VERSIONS.TERMS,
    privacyVersion: LEGAL_DOC_VERSIONS.PRIVACY,
    locale: "ar" as const,
  },
};

describe("AuthService.verifyOtp signup path", () => {
  it("records TERMS + PRIVACY consent and sets fullName on a fresh account", async () => {
    const { service, users, prisma } = makeDeps();

    await service.verifyOtp({
      phone: "+201000000001",
      code: "000000",
      signup: SIGNUP,
    });

    expect(users.recordConsent).toHaveBeenCalledWith(
      "user-1",
      [
        { doc: "TERMS", version: LEGAL_DOC_VERSIONS.TERMS },
        { doc: "PRIVACY", version: LEGAL_DOC_VERSIONS.PRIVACY },
      ],
      "ar",
    );
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { fullName: "Sara Test" },
    });
  });

  it("never clobbers an existing fullName on re-signup, but still appends consent", async () => {
    const { service, users, prisma } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(
      makeUser({ fullName: "Original Name" }),
    );

    await service.verifyOtp({
      phone: "+201000000001",
      code: "000000",
      signup: SIGNUP,
    });

    expect(users.recordConsent).toHaveBeenCalledTimes(1);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("rejects unknown consent versions BEFORE consuming the OTP", async () => {
    const { service, otp, users } = makeDeps();

    await expect(
      service.verifyOtp({
        phone: "+201000000001",
        code: "000000",
        signup: {
          ...SIGNUP,
          consent: { ...SIGNUP.consent, termsVersion: "v99-forged" },
        },
      }),
    ).rejects.toBeInstanceOf(ConsentVersionUnknownError);

    // The code must survive so the client can retry after updating.
    expect(otp.verify).not.toHaveBeenCalled();
    expect(users.recordConsent).not.toHaveBeenCalled();
  });

  it("login (no signup block) touches neither consent nor fullName", async () => {
    const { service, users, prisma } = makeDeps();

    const pair = await service.verifyOtp({
      phone: "+201000000001",
      code: "000000",
    });

    expect(users.recordConsent).not.toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(pair.user).toEqual({
      id: "user-1",
      role: "TALENT",
      roleConfirmed: false,
      locale: "ar",
    });
  });
});

describe("AuthService.setRole accountType", () => {
  it("persists accountType alongside the first role confirm", async () => {
    const { service, prisma } = makeDeps();
    prisma.user.findUniqueOrThrow.mockResolvedValue({
      ...makeUser(),
      talentProfile: null,
      producerProfile: null,
    });

    await service.setRole("user-1", {
      role: "TALENT",
      accountType: "ADULT_TALENT",
    });

    expect(prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          role: "TALENT",
          accountType: "ADULT_TALENT",
        }),
      }),
    );
  });

  it("fills a NULL accountType on re-confirm of an already-confirmed role", async () => {
    const { service, prisma } = makeDeps();
    prisma.user.findUniqueOrThrow.mockResolvedValue({
      ...makeUser({ roleConfirmedAt: new Date(), accountType: null }),
      talentProfile: null,
      producerProfile: null,
    });

    await service.setRole("user-1", {
      role: "TALENT",
      accountType: "ADULT_TALENT",
    });

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { accountType: "ADULT_TALENT" },
    });
  });

  it("leaves a set accountType untouched on plain re-confirm (immutable once set)", async () => {
    const { service, prisma } = makeDeps();
    prisma.user.findUniqueOrThrow.mockResolvedValue({
      ...makeUser({ roleConfirmedAt: new Date(), accountType: "ADULT_TALENT" }),
      talentProfile: null,
      producerProfile: null,
    });

    await service.setRole("user-1", {
      role: "TALENT",
      accountType: "ADULT_TALENT",
    });

    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("confirms role without accountType by writing NULL (old clients)", async () => {
    const { service, prisma } = makeDeps();
    prisma.user.findUniqueOrThrow.mockResolvedValue({
      ...makeUser(),
      talentProfile: null,
      producerProfile: null,
    });

    await service.setRole("user-1", { role: "PRODUCER" });

    const data = prisma.user.update.mock.calls[0][0].data;
    expect(data.role).toBe("PRODUCER");
    expect(data.accountType).toBeNull();
  });

  it("never lets a role switch keep the previous role's accountType (review finding)", async () => {
    const { service, prisma } = makeDeps();
    // Backfilled TALENT/ADULT_TALENT, never created a talent profile, then
    // switches to PRODUCER from an old client that omits accountType — the
    // stale ADULT_TALENT must not survive on a PRODUCER row.
    prisma.user.findUniqueOrThrow.mockResolvedValue({
      ...makeUser({ roleConfirmedAt: new Date(), accountType: "ADULT_TALENT" }),
      talentProfile: null,
      producerProfile: null,
    });

    await service.setRole("user-1", { role: "PRODUCER" });

    const data = prisma.user.update.mock.calls[0][0].data;
    expect(data.role).toBe("PRODUCER");
    expect(data.accountType).toBeNull();
  });
});

// =============================================================================
// Admin accounts use the back-office door only (/v1/admin/auth/*). The mobile
// doors must refuse them so there is exactly one way in.
// =============================================================================
describe("AuthService refuses ADMIN accounts on the mobile doors", () => {
  it("verifyOtp throws AdminAuthRequiredError and issues no tokens for an ADMIN user", async () => {
    const { service, prisma, tokens } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(makeUser({ role: "ADMIN" }));

    await expect(
      service.verifyOtp({ phone: "+201000000099", code: "000000" }),
    ).rejects.toBeInstanceOf(AdminAuthRequiredError);
    expect(tokens.issuePair).not.toHaveBeenCalled();
  });

  it("refresh only rotates TALENT/PRODUCER tokens", async () => {
    const { service, prisma, tokens } = makeDeps();
    tokens.rotate.mockResolvedValue({
      ...PAIR,
      userId: "user-1",
      role: "TALENT",
    });
    prisma.user.findUniqueOrThrow.mockResolvedValue(makeUser());

    await service.refresh({ refreshToken: "r" });

    expect(tokens.rotate).toHaveBeenCalledWith(
      "r",
      {},
      { allowRoles: ["TALENT", "PRODUCER"] },
    );
  });

  it("verifyOtp refuses a deleted (locked) account with ACCOUNT_LOCKED and issues no tokens", async () => {
    const { service, prisma, tokens, otp } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(
      makeUser({ deletedAt: new Date("2026-09-15T10:00:00Z") }),
    );

    await expect(
      service.verifyOtp({ phone: "+201000000001", code: "000000" }),
    ).rejects.toBeInstanceOf(AccountLockedError);
    // The code is consumed before the lock is revealed, so the door leaks
    // nothing to someone without the phone in hand.
    expect(otp.verify).toHaveBeenCalledTimes(1);
    expect(tokens.issuePair).not.toHaveBeenCalled();
  });

  it("reports isNewAccount=true only when this verify created the account (Q2.4)", async () => {
    const fresh = makeDeps();
    fresh.prisma.user.findUnique.mockResolvedValue(null);
    fresh.prisma.user.create.mockResolvedValue(makeUser({ id: "user-new" }));
    const created = await fresh.service.verifyOtp({
      phone: "+201000000002",
      code: "000000",
    });
    expect(created.isNewAccount).toBe(true);
    expect(fresh.prisma.user.create).toHaveBeenCalledTimes(1);

    const existing = makeDeps();
    const back = await existing.service.verifyOtp({
      phone: "+201000000001",
      code: "000000",
    });
    expect(back.isNewAccount).toBe(false);
    expect(existing.prisma.user.create).not.toHaveBeenCalled();
  });
});
