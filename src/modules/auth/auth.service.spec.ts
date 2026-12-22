import { Prisma } from "@prisma/client";
import { LEGAL_DOC_VERSIONS } from "@shared";

import {
  AccountExistsError,
  AccountLockedError,
  AccountTypeAlreadySetError,
  AccountTypeUnavailableError,
  AdminAuthRequiredError,
  ConsentVersionUnknownError,
  OtpTooManyAttemptsError,
  SignupRequiredError,
} from "../../common/errors/domain-errors";
import type { AppConfigService } from "../../config/config.service";
import type { PrismaService } from "../../infra/prisma/prisma.service";
import type { ReferralRedemptionService } from "../referral/referral-redemption.service";
import type { UsersService } from "../users/users.service";
import { GuardianMinors } from "../guardian/guardian-minors";

import { AuthService } from "./auth.service";
import type { OtpService } from "./otp/otp.service";
import {
  guardianSessionFlag,
  isGuardianAccount,
  toTokenUser,
} from "./session-user";
import type { TokenService } from "./tokens/token.service";

// =============================================================================
// AuthService spec — email + one-time code login (2026-11-02), the signup
// consent path on verify, and accountType on role confirm.
// =============================================================================

const PAIR = {
  accessToken: "a",
  refreshToken: "r",
  expiresIn: 900,
  typePending: false,
};
const EMAIL = "sara@demo.on-set.app";
const CODE_HASH = "hash-of-code";

/**
 * A FINISHED talent account by default (a live talent profile), the usual
 * "existing account". Pass `talentProfile: null` for a half-made row.
 */
function makeUser(overrides: Record<string, unknown> = {}) {
  return {
    id: "user-1",
    phone: "+201000000010",
    email: EMAIL,
    emailVerifiedAt: new Date("2026-11-01T00:00:00Z"),
    passwordHash: null,
    role: "TALENT",
    roleConfirmedAt: null,
    accountType: null,
    fullName: null,
    locale: "ar",
    // UX phase B4: every row has a plan; FREE and never changed by default.
    plan: "FREE",
    planChangedAt: null,
    deletedAt: null,
    talentProfile: { deletedAt: null },
    producerProfile: null,
    ...overrides,
  };
}

/** A row from a sign-up that stopped before the profile (no live profile). */
function halfMadeUser(overrides: Record<string, unknown> = {}) {
  return makeUser({ talentProfile: null, producerProfile: null, ...overrides });
}

function makeDeps(guardianMinors = false) {
  const prisma = {
    user: {
      findUnique: jest.fn().mockResolvedValue(makeUser()),
      create: jest
        .fn()
        .mockImplementation(({ data }) =>
          Promise.resolve(
            makeUser({ id: "user-new", ...data, consents: undefined }),
          ),
        ),
      update: jest
        .fn()
        .mockImplementation(({ where, data }) =>
          Promise.resolve(makeUser({ id: where.id, ...data })),
        ),
      findUniqueOrThrow: jest.fn(),
    },
    authIdentity: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    // A typed talent's profile, read before a referral check (no profile).
    talentProfile: { findUnique: jest.fn().mockResolvedValue(null) },
    // AuthRateLimit upsert (email/status); under the limit by default.
    $queryRaw: jest
      .fn()
      .mockResolvedValue([{ count: 1, windowStart: new Date() }]),
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation((fn: (tx: typeof prisma) => unknown) =>
    fn(prisma),
  );
  const referrals = {
    prepare: jest.fn().mockResolvedValue(null),
    redeemInTx: jest.fn().mockResolvedValue(true),
    releaseInTx: jest.fn().mockResolvedValue(undefined),
  };
  const otp = {
    request: jest.fn().mockResolvedValue(undefined),
    check: jest.fn().mockResolvedValue(CODE_HASH),
    consume: jest.fn().mockResolvedValue(undefined),
    release: jest.fn().mockResolvedValue(undefined),
    holdForSignup: jest.fn().mockResolvedValue(undefined),
  };
  const config = {
    emailStatus: { maxPerHour: 10, maxPerIpPerHour: 30 },
  };
  const tokens = {
    issuePair: jest.fn().mockResolvedValue(PAIR),
    revokeAllForUser: jest.fn().mockResolvedValue(undefined),
    revokeAllSessionsForUser: jest.fn().mockResolvedValue(undefined),
    rotate: jest.fn(),
  };
  const users = { recordConsent: jest.fn().mockResolvedValue(undefined) };
  const service = new AuthService(
    prisma as unknown as PrismaService,
    otp as unknown as OtpService,
    tokens as unknown as TokenService,
    users as unknown as UsersService,
    config as unknown as AppConfigService,
    referrals as unknown as ReferralRedemptionService,
    GuardianMinors.fixed(guardianMinors),
  );
  return { prisma, otp, tokens, users, referrals, service };
}

const SIGNUP = {
  fullName: "Sara Test",
  consent: {
    termsVersion: LEGAL_DOC_VERSIONS.TERMS,
    privacyVersion: LEGAL_DOC_VERSIONS.PRIVACY,
    locale: "en" as const,
  },
};

describe("AuthService.requestOtp", () => {
  it("emails an existing account in its saved locale, whatever the app sent", async () => {
    const { service, otp, prisma } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(makeUser({ locale: "en" }));

    await service.requestOtp({ email: EMAIL, locale: "ar" }, { ip: "1.2.3.4" });

    expect(otp.request).toHaveBeenCalledWith(EMAIL, {
      locale: "en",
      ip: "1.2.3.4",
      purpose: "SIGN_IN",
    });
  });

  it("emails an unknown address in the app's locale, Arabic by default", async () => {
    const { service, otp, prisma } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(null);

    await service.requestOtp({ email: "new@x.co", locale: "en" });
    await service.requestOtp({ email: "new@x.co" });

    expect(otp.request).toHaveBeenNthCalledWith(1, "new@x.co", {
      locale: "en",
      ip: undefined,
      purpose: "SIGN_UP",
    });
    expect(otp.request).toHaveBeenNthCalledWith(2, "new@x.co", {
      locale: "ar",
      ip: undefined,
      purpose: "SIGN_UP",
    });
  });

  // Round 4 set 2: the copy follows the same answer as email/status.
  it.each([
    ["a finished talent", makeUser(), "SIGN_IN"],
    [
      "a finished producer",
      makeUser({
        role: "PRODUCER",
        talentProfile: null,
        producerProfile: { deletedAt: null },
      }),
      "SIGN_IN",
    ],
    ["an admin", halfMadeUser({ role: "ADMIN" }), "SIGN_IN"],
    ["no account", null, "SIGN_UP"],
    ["a half-made row", halfMadeUser(), "SIGN_UP"],
    [
      "a deleted account",
      makeUser({ deletedAt: new Date("2026-09-15T10:00:00Z") }),
      "SIGN_UP",
    ],
  ])("sends %s the %s copy", async (_label, user, purpose) => {
    const { service, otp, prisma } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(user);

    await service.requestOtp({ email: EMAIL });

    expect(otp.request).toHaveBeenCalledWith(
      EMAIL,
      expect.objectContaining({ purpose }),
    );
    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { email: EMAIL },
      select: {
        locale: true,
        role: true,
        deletedAt: true,
        talentProfile: { select: { deletedAt: true } },
        producerProfile: { select: { deletedAt: true } },
      },
    });
  });
});

// =============================================================================
// Round 4 set 2 (§1.1): POST /auth/email/status — exists for a finished
// account or an admin; rate limited per IP and per email in their own
// buckets; reads one row and writes nothing else.
// =============================================================================
describe("AuthService.emailStatus", () => {
  it.each([
    ["a finished talent", makeUser(), true],
    [
      "a finished producer",
      makeUser({
        role: "PRODUCER",
        talentProfile: null,
        producerProfile: { deletedAt: null },
      }),
      true,
    ],
    ["an admin", halfMadeUser({ role: "ADMIN" }), true],
    ["an unknown address", null, false],
    ["a half-made row", halfMadeUser(), false],
    [
      "a half-made row that confirmed a role",
      halfMadeUser({ role: "PRODUCER", roleConfirmedAt: new Date() }),
      false,
    ],
    [
      "a deleted account",
      makeUser({ deletedAt: new Date("2026-09-15T10:00:00Z") }),
      false,
    ],
  ])(
    "answers %s with exists: %s and nothing else",
    async (_l, user, exists) => {
      const { service, prisma, otp, tokens } = makeDeps();
      prisma.user.findUnique.mockResolvedValue(user);

      const result = await service.emailStatus(
        { email: EMAIL },
        { ip: "1.2.3.4" },
      );

      expect(result).toEqual({ exists });
      expect(prisma.user.findUnique).toHaveBeenCalledWith({
        where: { email: EMAIL },
        select: {
          role: true,
          deletedAt: true,
          talentProfile: { select: { deletedAt: true } },
          producerProfile: { select: { deletedAt: true } },
        },
      });
      expect(otp.request).not.toHaveBeenCalled();
      expect(prisma.user.create).not.toHaveBeenCalled();
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(tokens.issuePair).not.toHaveBeenCalled();
    },
  );

  function bucketKeys(prisma: ReturnType<typeof makeDeps>["prisma"]) {
    // $queryRaw is a tagged template: the first value is the bucket key.
    return prisma.$queryRaw.mock.calls.map((call) => call[1] as string);
  }

  it("counts the IP bucket, then the email bucket, never the code-request ones", async () => {
    const { service, prisma } = makeDeps();

    await service.emailStatus({ email: EMAIL }, { ip: "1.2.3.4" });

    expect(bucketKeys(prisma)).toEqual([
      "email-status:ip:1.2.3.4",
      `email-status:email:${EMAIL}`,
    ]);
  });

  it.each([
    ["an IPv6 address by its /64", "2001:DB8:A:B:1:2:3:4", "2001:db8:a:b::/64"],
    ["an IPv4-mapped address by its IPv4", "::ffff:1.2.3.4", "1.2.3.4"],
  ])("keys the IP bucket of %s", async (_label, ip, subject) => {
    const { service, prisma } = makeDeps();

    await service.emailStatus({ email: EMAIL }, { ip });

    expect(bucketKeys(prisma)[0]).toBe(`email-status:ip:${subject}`);
  });

  it("counts only the email bucket when the IP is unknown", async () => {
    const { service, prisma } = makeDeps();

    await service.emailStatus({ email: EMAIL });

    expect(bucketKeys(prisma)).toEqual([`email-status:email:${EMAIL}`]);
  });

  it.each([
    ["the IP", 31, 1],
    ["the email", 1, 11],
  ])(
    "answers 429 OTP_TOO_MANY_ATTEMPTS with retryAfterSeconds over %s limit, before any lookup",
    async (_label, ipCount, emailCount) => {
      const { service, prisma } = makeDeps();
      const windowStart = new Date(Date.now() - 10 * 60_000);
      prisma.$queryRaw
        .mockResolvedValueOnce([{ count: ipCount, windowStart }])
        .mockResolvedValueOnce([{ count: emailCount, windowStart }]);

      const err = await service
        .emailStatus({ email: EMAIL }, { ip: "1.2.3.4" })
        .catch((e: unknown) => e);

      expect(err).toBeInstanceOf(OtpTooManyAttemptsError);
      const tooMany = err as OtpTooManyAttemptsError;
      expect(tooMany.status).toBe(429);
      expect(tooMany.code).toBe("OTP_TOO_MANY_ATTEMPTS");
      expect(tooMany.params).toEqual({
        retryAfterSeconds: expect.any(Number),
      });
      // 50 minutes left in the one-hour window.
      expect(tooMany.params.retryAfterSeconds).toBeGreaterThan(49 * 60);
      expect(tooMany.params.retryAfterSeconds).toBeLessThanOrEqual(50 * 60);
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
    },
  );
});

describe("AuthService.verifyOtp — unknown email", () => {
  it("answers SIGNUP_REQUIRED without consuming the code or creating an account", async () => {
    const { service, prisma, otp, tokens } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(null);

    await expect(
      service.verifyOtp({ email: "new@x.co", code: "123456" }),
    ).rejects.toBeInstanceOf(SignupRequiredError);

    expect(otp.check).toHaveBeenCalledWith("new@x.co", "123456");
    expect(otp.consume).not.toHaveBeenCalled();
    // The retry with name + consent must not find the attempt budget one
    // short (a user at the cap would otherwise be locked out of it).
    expect(otp.release).toHaveBeenCalledWith("new@x.co", CODE_HASH);
    // Round 4 set 2 (§1.3): and the code stays usable through the sign-up
    // screens.
    expect(otp.holdForSignup).toHaveBeenCalledWith("new@x.co", CODE_HASH);
    expect(prisma.user.create).not.toHaveBeenCalled();
    expect(tokens.issuePair).not.toHaveBeenCalled();
  });

  it("does not hold the code open once the signup block arrives", async () => {
    const { service, prisma, otp } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(null);

    await service.verifyOtp({
      email: "new@x.co",
      code: "123456",
      signup: SIGNUP,
    });

    expect(otp.holdForSignup).not.toHaveBeenCalled();
    expect(otp.release).not.toHaveBeenCalled();
  });

  it("creates the account WITH its consent rows in one write when the signup block is present", async () => {
    const { service, prisma, otp, users } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(null);

    const pair = await service.verifyOtp({
      email: "new@x.co",
      code: "123456",
      signup: SIGNUP,
    });

    expect(otp.consume).toHaveBeenCalledWith("new@x.co", CODE_HASH);
    const data = prisma.user.create.mock.calls[0][0].data;
    expect(data).toEqual(
      expect.objectContaining({
        email: "new@x.co",
        role: "TALENT",
        locale: "en",
        fullName: "Sara Test",
        emailVerifiedAt: expect.any(Date),
        consents: {
          create: [
            { doc: "TERMS", version: LEGAL_DOC_VERSIONS.TERMS, locale: "en" },
            {
              doc: "PRIVACY",
              version: LEGAL_DOC_VERSIONS.PRIVACY,
              locale: "en",
            },
          ],
        },
      }),
    );
    expect(data.phone).toBeUndefined();
    // Consent rode the create; no second, separable write.
    expect(users.recordConsent).not.toHaveBeenCalled();
    expect(pair.isNewAccount).toBe(true);
  });

  it("falls back to the winner's row when two signups race on one address", async () => {
    const { service, prisma } = makeDeps();
    prisma.user.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(makeUser({ id: "winner" }));
    prisma.user.create.mockRejectedValue(
      Object.assign(new Error("unique"), { code: "P2002" }),
    );

    const pair = await service.verifyOtp({
      email: EMAIL,
      code: "123456",
      signup: SIGNUP,
    });

    expect(pair.user.id).toBe("winner");
    expect(pair.isNewAccount).toBe(false);
  });
});

describe("AuthService.verifyOtp — existing account", () => {
  it("logs in, consumes the code, and touches neither consent nor fullName", async () => {
    const { service, users, prisma, otp } = makeDeps();

    const pair = await service.verifyOtp({ email: EMAIL, code: "000000" });

    expect(otp.consume).toHaveBeenCalledWith(EMAIL, CODE_HASH);
    expect(users.recordConsent).not.toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
    // UX phase B1: a live talent profile makes the account typed, whatever
    // roleConfirmedAt says (the token service reports typePending: false).
    expect(pair.user).toEqual({
      id: "user-1",
      role: "TALENT",
      roleConfirmed: true,
      locale: "ar",
      fullName: null,
      email: EMAIL,
      emailVerified: true,
      plan: "FREE",
      planChangedAt: null,
    });
    expect(pair.isNewAccount).toBe(false);
  });

  it("review 1: the first proof of the address unlinks unverified identities and ends every session", async () => {
    const { service, prisma, tokens } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(
      makeUser({ emailVerifiedAt: null }),
    );

    await service.verifyOtp({ email: EMAIL, code: "000000" });

    expect(prisma.authIdentity.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", emailVerified: false },
    });
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: {
        emailVerifiedAt: expect.any(Date),
        passwordHash: null,
        sessionVersion: { increment: 1 },
      },
    });
    // Not only when there was a password: whatever was attached before the
    // proof may be someone else's.
    expect(tokens.revokeAllSessionsForUser).toHaveBeenCalledWith("user-1");
    expect(
      tokens.revokeAllSessionsForUser.mock.invocationCallOrder[0],
    ).toBeLessThan(tokens.issuePair.mock.invocationCallOrder[0]);
  });

  it("clears a password set before the address was proven and ends every session (takeover guard)", async () => {
    const { service, prisma, tokens } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(
      makeUser({ emailVerifiedAt: null, passwordHash: "scrypt$planted" }),
    );

    await service.verifyOtp({ email: EMAIL, code: "000000" });

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: {
        emailVerifiedAt: expect.any(Date),
        passwordHash: null,
        sessionVersion: { increment: 1 },
      },
    });
    expect(tokens.revokeAllSessionsForUser).toHaveBeenCalledWith("user-1");
  });

  it("leaves the password and sessions alone once the address is already proven", async () => {
    const { service, prisma, tokens } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(
      makeUser({ passwordHash: "scrypt$owned" }),
    );

    await service.verifyOtp({ email: EMAIL, code: "000000" });

    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(tokens.revokeAllSessionsForUser).not.toHaveBeenCalled();
  });

  it("appends consent and writes the typed name and locale over a half-made row's", async () => {
    const { service, users, prisma } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(
      halfMadeUser({ fullName: "Original Name", locale: "ar" }),
    );

    const pair = await service.verifyOtp({
      email: EMAIL,
      code: "000000",
      signup: SIGNUP,
    });

    expect(users.recordConsent).toHaveBeenCalledWith(
      "user-1",
      [
        { doc: "TERMS", version: LEGAL_DOC_VERSIONS.TERMS },
        { doc: "PRIVACY", version: LEGAL_DOC_VERSIONS.PRIVACY },
      ],
      "en",
    );
    expect(prisma.user.update).toHaveBeenCalledTimes(1);
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { fullName: "Sara Test", locale: "en" },
    });
    // The pair reports the row as it now is.
    expect(pair.user.locale).toBe("en");
    expect(pair.isNewAccount).toBe(false);
  });

  it("sets fullName and locale on a re-signup when the row has no name", async () => {
    const { service, prisma } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(halfMadeUser());

    await service.verifyOtp({ email: EMAIL, code: "000000", signup: SIGNUP });

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { fullName: "Sara Test", locale: "en" },
    });
  });

  it("rejects unknown consent versions BEFORE spending an attempt", async () => {
    const { service, otp, users } = makeDeps();

    await expect(
      service.verifyOtp({
        email: EMAIL,
        code: "000000",
        signup: {
          ...SIGNUP,
          consent: { ...SIGNUP.consent, termsVersion: "v99-forged" },
        },
      }),
    ).rejects.toBeInstanceOf(ConsentVersionUnknownError);

    expect(otp.check).not.toHaveBeenCalled();
    expect(otp.consume).not.toHaveBeenCalled();
    expect(users.recordConsent).not.toHaveBeenCalled();
  });

  it("issues no tokens when the code check fails", async () => {
    const { service, otp, tokens, prisma } = makeDeps();
    otp.check.mockRejectedValue(new Error("OTP_INVALID"));

    await expect(
      service.verifyOtp({ email: EMAIL, code: "999999" }),
    ).rejects.toThrow("OTP_INVALID");
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(tokens.issuePair).not.toHaveBeenCalled();
  });
});

// =============================================================================
// Round 4 (A1): a signup block on an email that already has a FINISHED
// account answers 409 ACCOUNT_EXISTS { role } — after the code is checked,
// without consuming it, and without touching the account. A half-made row
// (no live profile for its role) still signs up as before.
// =============================================================================
describe("AuthService.verifyOtp — signup on an existing account (A1)", () => {
  const LIVE = { deletedAt: null };
  const finishedTalent = () =>
    makeUser({
      fullName: "Original Name",
      roleConfirmedAt: new Date("2026-11-01T00:00:00Z"),
      talentProfile: LIVE,
      producerProfile: null,
    });
  const finishedProducer = () =>
    makeUser({
      role: "PRODUCER",
      fullName: "Original Name",
      roleConfirmedAt: new Date("2026-11-01T00:00:00Z"),
      talentProfile: null,
      producerProfile: LIVE,
    });

  async function refusal(
    service: AuthService,
    input: Parameters<AuthService["verifyOtp"]>[0],
  ): Promise<AccountExistsError> {
    const err = await service.verifyOtp(input).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AccountExistsError);
    return err as AccountExistsError;
  }

  it("answers 409 ACCOUNT_EXISTS with the talent role and leaves code and account alone", async () => {
    const { service, prisma, otp, tokens, users } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(finishedTalent());

    const err = await refusal(service, {
      email: EMAIL,
      code: "000000",
      signup: SIGNUP,
    });

    expect(err.status).toBe(409);
    expect(err.code).toBe("ACCOUNT_EXISTS");
    expect(err.params).toEqual({ role: "TALENT" });
    expect(otp.check).toHaveBeenCalledWith(EMAIL, "000000");
    expect(otp.consume).not.toHaveBeenCalled();
    // The correct check gives its attempt back, so the same-code retry
    // works even for someone who used the rest of the budget on typos.
    expect(otp.release).toHaveBeenCalledWith(EMAIL, CODE_HASH);
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(prisma.user.create).not.toHaveBeenCalled();
    expect(users.recordConsent).not.toHaveBeenCalled();
    expect(tokens.issuePair).not.toHaveBeenCalled();
  });

  it("names the producer role for a finished producer account", async () => {
    const { service, prisma } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(finishedProducer());

    const err = await refusal(service, {
      email: EMAIL,
      code: "000000",
      signup: SIGNUP,
    });

    expect(err.params).toEqual({ role: "PRODUCER" });
  });

  it("reads the profiles in the same lookup as the account", async () => {
    const { service, prisma } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(finishedTalent());

    await refusal(service, { email: EMAIL, code: "000000", signup: SIGNUP });

    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { email: EMAIL },
      include: {
        talentProfile: { select: { deletedAt: true } },
        producerProfile: { select: { deletedAt: true } },
      },
    });
  });

  it("signs the finished account in on the retry with the same code and no signup block", async () => {
    const { service, prisma, otp, users } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(finishedProducer());

    const pair = await service.verifyOtp({ email: EMAIL, code: "000000" });

    expect(otp.consume).toHaveBeenCalledWith(EMAIL, CODE_HASH);
    expect(otp.release).not.toHaveBeenCalled();
    expect(users.recordConsent).not.toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(pair.user).toEqual({
      id: "user-1",
      role: "PRODUCER",
      roleConfirmed: true,
      locale: "ar",
      fullName: "Original Name",
      email: EMAIL,
      emailVerified: true,
      plan: "FREE",
      planChangedAt: null,
    });
    expect(pair.isNewAccount).toBe(false);
  });

  it("never reaches the account lookup on a wrong code, so emails cannot be probed", async () => {
    const { service, prisma, otp } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(finishedTalent());
    otp.check.mockRejectedValue(new Error("OTP_INVALID"));

    await expect(
      service.verifyOtp({ email: EMAIL, code: "999999", signup: SIGNUP }),
    ).rejects.toThrow("OTP_INVALID");

    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(otp.release).not.toHaveBeenCalled();
  });

  it.each([
    ["never picked a role", {}],
    [
      "picked a role but never made the profile",
      { role: "PRODUCER", roleConfirmedAt: new Date("2026-11-01T00:00:00Z") },
    ],
  ])(
    "lets a half-made account (%s) sign up as before",
    async (_label, overrides) => {
      const { service, prisma, otp, users, tokens } = makeDeps();
      prisma.user.findUnique.mockResolvedValue(
        makeUser({ talentProfile: null, producerProfile: null, ...overrides }),
      );

      const pair = await service.verifyOtp({
        email: EMAIL,
        code: "000000",
        signup: SIGNUP,
      });

      expect(otp.consume).toHaveBeenCalledWith(EMAIL, CODE_HASH);
      expect(otp.release).not.toHaveBeenCalled();
      expect(users.recordConsent).toHaveBeenCalledTimes(1);
      expect(prisma.user.update).toHaveBeenCalledWith({
        where: { id: "user-1" },
        data: { fullName: "Sara Test", locale: "en" },
      });
      expect(tokens.issuePair).toHaveBeenCalledTimes(1);
      expect(pair.isNewAccount).toBe(false);
    },
  );

  it("keeps ADMIN_AUTH_REQUIRED (code consumed, no 409) for an admin account", async () => {
    const { service, prisma, otp, tokens } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(
      makeUser({
        role: "ADMIN",
        roleConfirmedAt: new Date("2026-11-01T00:00:00Z"),
        talentProfile: null,
        producerProfile: null,
      }),
    );

    await expect(
      service.verifyOtp({ email: EMAIL, code: "000000", signup: SIGNUP }),
    ).rejects.toBeInstanceOf(AdminAuthRequiredError);

    expect(otp.consume).toHaveBeenCalledTimes(1);
    expect(otp.release).not.toHaveBeenCalled();
    expect(tokens.issuePair).not.toHaveBeenCalled();
  });

  it("keeps ACCOUNT_LOCKED (code consumed, no 409) for a deleted account", async () => {
    const { service, prisma, otp } = makeDeps();
    const deletedAt = new Date("2026-09-15T10:00:00Z");
    prisma.user.findUnique.mockResolvedValue(
      makeUser({
        deletedAt,
        roleConfirmedAt: new Date("2026-11-01T00:00:00Z"),
        talentProfile: { deletedAt },
        producerProfile: null,
      }),
    );

    await expect(
      service.verifyOtp({ email: EMAIL, code: "000000", signup: SIGNUP }),
    ).rejects.toBeInstanceOf(AccountLockedError);

    expect(otp.consume).toHaveBeenCalledTimes(1);
    expect(otp.release).not.toHaveBeenCalled();
  });
});

// =============================================================================
// Round 4 set 2 (§1.2): verify WITHOUT a signup block signs in exactly the
// addresses email/status calls `exists` (a finished account; an admin goes to
// the back office). Any other row answers SIGNUP_REQUIRED and keeps the code
// — a half-made row too, which then completes sign-up with the signup block.
// A deleted account keeps ACCOUNT_LOCKED.
// =============================================================================
describe("AuthService.verifyOtp — no signup block (set 2)", () => {
  it.each([
    ["never picked a role", {}],
    [
      "picked a role but never made the profile",
      { role: "PRODUCER", roleConfirmedAt: new Date("2026-11-01T00:00:00Z") },
    ],
  ])(
    "answers SIGNUP_REQUIRED to a half-made row (%s), keeping and holding the code",
    async (_label, overrides) => {
      const { service, prisma, otp, tokens, users } = makeDeps();
      prisma.user.findUnique.mockResolvedValue(halfMadeUser(overrides));

      await expect(
        service.verifyOtp({ email: EMAIL, code: "000000" }),
      ).rejects.toBeInstanceOf(SignupRequiredError);

      expect(otp.consume).not.toHaveBeenCalled();
      expect(otp.release).toHaveBeenCalledWith(EMAIL, CODE_HASH);
      expect(otp.holdForSignup).toHaveBeenCalledWith(EMAIL, CODE_HASH);
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(users.recordConsent).not.toHaveBeenCalled();
      expect(tokens.issuePair).not.toHaveBeenCalled();
    },
  );

  it("signs a finished account in without holding anything open", async () => {
    const { service, otp } = makeDeps();

    await service.verifyOtp({ email: EMAIL, code: "000000" });

    expect(otp.consume).toHaveBeenCalledWith(EMAIL, CODE_HASH);
    expect(otp.release).not.toHaveBeenCalled();
    expect(otp.holdForSignup).not.toHaveBeenCalled();
  });

  it("keeps ACCOUNT_LOCKED for a deleted half-made row (code consumed, no SIGNUP_REQUIRED)", async () => {
    const { service, prisma, otp } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(
      halfMadeUser({ deletedAt: new Date("2026-09-15T10:00:00Z") }),
    );

    await expect(
      service.verifyOtp({ email: EMAIL, code: "000000" }),
    ).rejects.toBeInstanceOf(AccountLockedError);

    expect(otp.consume).toHaveBeenCalledTimes(1);
    expect(otp.release).not.toHaveBeenCalled();
    expect(otp.holdForSignup).not.toHaveBeenCalled();
  });

  it("keeps ADMIN_AUTH_REQUIRED for an admin without a profile (code consumed)", async () => {
    const { service, prisma, otp } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(halfMadeUser({ role: "ADMIN" }));

    await expect(
      service.verifyOtp({ email: EMAIL, code: "000000" }),
    ).rejects.toBeInstanceOf(AdminAuthRequiredError);

    expect(otp.consume).toHaveBeenCalledTimes(1);
    expect(otp.holdForSignup).not.toHaveBeenCalled();
  });

  it("does not hold the code open on ACCOUNT_EXISTS", async () => {
    const { service, otp } = makeDeps();

    await expect(
      service.verifyOtp({ email: EMAIL, code: "000000", signup: SIGNUP }),
    ).rejects.toBeInstanceOf(AccountExistsError);

    expect(otp.release).toHaveBeenCalledWith(EMAIL, CODE_HASH);
    expect(otp.holdForSignup).not.toHaveBeenCalled();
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
      service.verifyOtp({ email: "admin@onset.dev", code: "000000" }),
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
      service.verifyOtp({ email: EMAIL, code: "000000" }),
    ).rejects.toBeInstanceOf(AccountLockedError);
    // The code is consumed before the lock is revealed, so the door leaks
    // nothing to someone without the mailbox in hand.
    expect(otp.consume).toHaveBeenCalledTimes(1);
    expect(tokens.issuePair).not.toHaveBeenCalled();
  });
});

// =============================================================================
// Talent referral program (contract §4): which role calls ask for a code,
// take a seat or give one back. The rules themselves are in
// ReferralRedemptionService and test/integration/referral-redemption.spec.ts.
// =============================================================================
describe("AuthService.setRole referral redemption", () => {
  const PLAN = {
    codeId: "code-1",
    kind: "PERSONAL" as const,
    ownerUserId: "owner-1",
    deviceId: null,
    flagged: false,
    required: true,
  };

  it("prepares and redeems for a talent with no profile and no redemption", async () => {
    const { service, prisma, referrals } = makeDeps();
    prisma.user.findUniqueOrThrow.mockResolvedValue(
      halfMadeUser({ email: "t@example.test", referralRedemption: null }),
    );
    referrals.prepare.mockResolvedValue(PLAN);

    await service.setRole(
      "user-1",
      {
        role: "TALENT",
        referralCode: "ONSET-7KQ4M2XA",
        deviceId: "dev-1",
      },
      { ip: "198.51.100.9" },
    );

    expect(referrals.prepare).toHaveBeenCalledWith({
      userId: "user-1",
      email: "t@example.test",
      talentConfirmedAt: null,
      referralCode: "ONSET-7KQ4M2XA",
      deviceId: "dev-1",
      ip: "198.51.100.9",
    });
    expect(referrals.redeemInTx).toHaveBeenCalledWith(prisma, "user-1", PLAN);
    // The write row-locks the user before it reads and writes.
    expect(prisma.$queryRaw).toHaveBeenCalled();
  });

  it("passes when a confirmed talent's role was confirmed (the switch start rule)", async () => {
    const { service, prisma, referrals } = makeDeps();
    const confirmedAt = new Date("2026-12-01T00:00:00Z");
    prisma.user.findUniqueOrThrow.mockResolvedValue(
      halfMadeUser({
        role: "TALENT",
        roleConfirmedAt: confirmedAt,
        referralRedemption: null,
      }),
    );
    referrals.prepare.mockResolvedValue(null);

    await service.setRole("user-1", { role: "TALENT" });

    expect(referrals.prepare).toHaveBeenCalledWith(
      expect.objectContaining({ talentConfirmedAt: confirmedAt }),
    );
  });

  it("never asks an existing talent, a redeemed user or a producer", async () => {
    for (const [user, role] of [
      [makeUser({ referralRedemption: null }), "TALENT"],
      [halfMadeUser({ referralRedemption: { id: "r1" } }), "TALENT"],
      [halfMadeUser({ referralRedemption: null }), "PRODUCER"],
    ] as const) {
      const { service, prisma, referrals } = makeDeps();
      prisma.user.findUniqueOrThrow.mockResolvedValue(user);
      await service.setRole("user-1", { role, referralCode: "X" });
      expect(referrals.prepare).not.toHaveBeenCalled();
      expect(referrals.redeemInTx).not.toHaveBeenCalled();
    }
  });

  it("review 5: a round-4 sign-up checks the referral before its transaction opens", async () => {
    const { service, prisma, referrals } = makeDeps();
    prisma.user.findUniqueOrThrow.mockResolvedValue({ roleConfirmedAt: null });
    referrals.prepare.mockResolvedValue(PLAN);

    await service.createAccount(
      {
        email: "new@example.test",
        emailVerified: true,
        role: "TALENT",
        referralCode: "ONSET-7KQ4M2XA",
        deviceId: "dev-1",
        consent: SIGNUP.consent,
      },
      { ip: "198.51.100.9" },
    );

    // No row yet: no user id, nothing confirmed.
    expect(referrals.prepare).toHaveBeenCalledWith({
      userId: null,
      email: "new@example.test",
      talentConfirmedAt: null,
      referralCode: "ONSET-7KQ4M2XA",
      deviceId: "dev-1",
      ip: "198.51.100.9",
    });
    // Outside the transaction, so it never needs a second connection while
    // the transaction holds one.
    expect(referrals.prepare.mock.invocationCallOrder[0]).toBeLessThan(
      prisma.$transaction.mock.invocationCallOrder[0],
    );
    expect(referrals.redeemInTx).toHaveBeenCalledWith(prisma, "user-new", PLAN);
  });

  it("a refused referral on a round-4 sign-up writes nothing", async () => {
    const { service, prisma, referrals } = makeDeps();
    referrals.prepare.mockRejectedValue(new Error("REFERRAL_CODE_REQUIRED"));

    await expect(
      service.createAccount(
        {
          email: "new@example.test",
          emailVerified: false,
          role: "TALENT",
          consent: SIGNUP.consent,
        },
        {},
      ),
    ).rejects.toThrow("REFERRAL_CODE_REQUIRED");
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it("writes nothing when prepare refuses", async () => {
    const { service, prisma, referrals } = makeDeps();
    prisma.user.findUniqueOrThrow.mockResolvedValue(
      halfMadeUser({ referralRedemption: null }),
    );
    referrals.prepare.mockRejectedValue(new Error("REFERRAL_CODE_REQUIRED"));

    await expect(service.setRole("user-1", { role: "TALENT" })).rejects.toThrow(
      "REFERRAL_CODE_REQUIRED",
    );
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("releases the seat when leaving TALENT before the profile exists", async () => {
    const { service, prisma, referrals } = makeDeps();
    prisma.user.findUniqueOrThrow.mockResolvedValue(
      halfMadeUser({
        roleConfirmedAt: new Date(),
        referralRedemption: { id: "r1" },
      }),
    );

    await service.setRole("user-1", { role: "PRODUCER" });

    expect(referrals.releaseInTx).toHaveBeenCalledWith(prisma, "user-1");
  });

  it("retries once after a racing first redemption (unique userId)", async () => {
    const { service, prisma, referrals } = makeDeps();
    prisma.user.findUniqueOrThrow
      .mockResolvedValueOnce(halfMadeUser({ referralRedemption: null }))
      .mockResolvedValue(halfMadeUser({ referralRedemption: { id: "r1" } }));
    referrals.prepare.mockResolvedValue(PLAN);
    referrals.redeemInTx.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("dup", {
        code: "P2002",
        clientVersion: "5",
      }),
    );

    await service.setRole("user-1", { role: "TALENT", referralCode: "X" });

    expect(referrals.redeemInTx).toHaveBeenCalledTimes(1);
    expect(prisma.user.update).toHaveBeenCalledTimes(1);
  });
});

describe("UX phase B1: sign-up without a type, the age tick, POST /auth/account-type", () => {
  const PLAN = {
    codeId: "code-1",
    kind: "PERSONAL" as const,
    ownerUserId: "owner-1",
    deviceId: null,
    flagged: false,
    required: true,
  };

  /** $queryRaw answers the type-pending reads in order; the locks get []. */
  function typePendingReads(
    prisma: ReturnType<typeof makeDeps>["prisma"],
    ...answers: boolean[]
  ): void {
    prisma.$queryRaw.mockImplementation((strings: TemplateStringsArray) =>
      Promise.resolve(
        strings.join("").includes('"typePending"')
          ? [{ typePending: answers.shift() ?? false }]
          : [],
      ),
    );
  }

  it("creates an account without a role: no referral check, no role write, verification required", async () => {
    const { service, prisma, referrals } = makeDeps();

    const user = await service.createAccount(
      {
        email: "new@example.test",
        emailVerified: false,
        passwordHash: "scrypt$hash",
        referralCode: "IGNORED-1",
        consent: SIGNUP.consent,
      },
      {},
    );

    expect(referrals.prepare).not.toHaveBeenCalled();
    expect(referrals.redeemInTx).not.toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
    const data = prisma.user.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      role: "TALENT",
      emailVerifiedAt: null,
      emailVerificationRequired: true,
    });
    expect(data.roleConfirmedAt).toBeUndefined();
    expect(user.id).toBe("user-new");
  });

  it("an Apple/Google account needs no verification", async () => {
    const { service, prisma } = makeDeps();

    await service.createAccount(
      {
        email: "new@example.test",
        emailVerified: true,
        consent: SIGNUP.consent,
      },
      {},
    );

    expect(prisma.user.create.mock.calls[0][0].data).toMatchObject({
      emailVerificationRequired: false,
    });
  });

  it("records the age tick with TERMS and PRIVACY in the same write", async () => {
    const { service, prisma } = makeDeps();

    await service.createAccount(
      {
        email: "new@example.test",
        emailVerified: false,
        consent: { ...SIGNUP.consent, ageConfirmationVersion: "2026-12-21" },
      },
      {},
    );

    expect(prisma.user.create.mock.calls[0][0].data.consents).toEqual({
      create: [
        { doc: "TERMS", version: LEGAL_DOC_VERSIONS.TERMS, locale: "en" },
        { doc: "PRIVACY", version: LEGAL_DOC_VERSIONS.PRIVACY, locale: "en" },
        { doc: "SIGNUP_AGE_CONFIRMATION", version: "2026-12-21", locale: "en" },
      ],
    });
  });

  it("refuses an unknown age-tick version before anything is written", async () => {
    const { service, prisma, otp } = makeDeps();

    await expect(
      service.createAccount(
        {
          email: "new@example.test",
          emailVerified: false,
          consent: { ...SIGNUP.consent, ageConfirmationVersion: "1999-01-01" },
        },
        {},
      ),
    ).rejects.toBeInstanceOf(ConsentVersionUnknownError);
    await expect(
      service.verifyOtp({
        email: "new@x.co",
        code: "123456",
        signup: {
          ...SIGNUP,
          consent: { ...SIGNUP.consent, ageConfirmationVersion: "bogus" },
        },
      }),
    ).rejects.toBeInstanceOf(ConsentVersionUnknownError);
    expect(otp.check).not.toHaveBeenCalled();
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it("otp/verify's signup block records the age tick on a new account", async () => {
    const { service, prisma } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(null);

    await service.verifyOtp({
      email: "new@x.co",
      code: "123456",
      signup: {
        ...SIGNUP,
        consent: { ...SIGNUP.consent, ageConfirmationVersion: "2026-12-21" },
      },
    });

    expect(
      prisma.user.create.mock.calls[0][0].data.consents.create,
    ).toContainEqual({
      doc: "SIGNUP_AGE_CONFIRMATION",
      version: "2026-12-21",
      locale: "en",
    });
  });

  it("refuses GUARDIAN while that flow is closed, before reading anything", async () => {
    const { service, prisma } = makeDeps();

    const err = await service
      .setAccountType("user-1", { type: "GUARDIAN" })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AccountTypeUnavailableError);
    expect((err as AccountTypeUnavailableError).params).toEqual({
      type: "GUARDIAN",
    });
    expect(prisma.user.findUniqueOrThrow).not.toHaveBeenCalled();
  });

  it("types a typeless account with the account type of its role, then reissues", async () => {
    const { service, prisma, tokens, referrals } = makeDeps();
    prisma.user.findUniqueOrThrow
      .mockResolvedValueOnce(halfMadeUser({ referralRedemption: null }))
      .mockResolvedValueOnce({ roleConfirmedAt: null });
    typePendingReads(prisma, true, true);

    await service.setAccountType("user-1", { type: "PRODUCER" });

    expect(referrals.prepare).not.toHaveBeenCalled();
    expect(referrals.releaseInTx).toHaveBeenCalledWith(prisma, "user-1");
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: expect.objectContaining({
        role: "PRODUCER",
        accountType: "AGENT_CLIENT",
        roleConfirmedAt: expect.any(Date),
      }),
    });
    expect(tokens.revokeAllForUser).toHaveBeenCalledWith("user-1");
    expect(tokens.issuePair).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", role: "PRODUCER" }),
    );
  });

  it("takes the referral seat for TALENT, checked before the transaction", async () => {
    const { service, prisma, referrals } = makeDeps();
    prisma.user.findUniqueOrThrow
      .mockResolvedValueOnce(halfMadeUser({ referralRedemption: null }))
      .mockResolvedValueOnce({ roleConfirmedAt: null });
    typePendingReads(prisma, true, true);
    referrals.prepare.mockResolvedValue(PLAN);

    await service.setAccountType(
      "user-1",
      { type: "TALENT", referralCode: "ONSET-7KQ4M2XA", deviceId: "dev-1" },
      { ip: "198.51.100.9" },
    );

    expect(referrals.prepare).toHaveBeenCalledWith({
      userId: "user-1",
      email: EMAIL,
      talentConfirmedAt: null,
      referralCode: "ONSET-7KQ4M2XA",
      deviceId: "dev-1",
      ip: "198.51.100.9",
    });
    expect(referrals.prepare.mock.invocationCallOrder[0]).toBeLessThan(
      prisma.$transaction.mock.invocationCallOrder[0],
    );
    expect(referrals.redeemInTx).toHaveBeenCalledWith(prisma, "user-1", PLAN);
    expect(prisma.user.update.mock.calls[0][0].data).toMatchObject({
      role: "TALENT",
      accountType: "ADULT_TALENT",
    });
  });

  it("a refused referral code writes nothing", async () => {
    const { service, prisma, referrals } = makeDeps();
    prisma.user.findUniqueOrThrow.mockResolvedValueOnce(
      halfMadeUser({ referralRedemption: null }),
    );
    typePendingReads(prisma, true);
    referrals.prepare.mockRejectedValue(new Error("REFERRAL_CODE_REQUIRED"));

    await expect(
      service.setAccountType("user-1", { type: "TALENT" }),
    ).rejects.toThrow("REFERRAL_CODE_REQUIRED");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("the same type again answers as the first time and writes nothing", async () => {
    const { service, prisma, tokens, referrals } = makeDeps();
    prisma.user.findUniqueOrThrow.mockResolvedValueOnce(
      makeUser({
        role: "PRODUCER",
        roleConfirmedAt: new Date(),
        accountType: "AGENT_CLIENT",
        referralRedemption: null,
      }),
    );
    typePendingReads(prisma, false);

    const pair = await service.setAccountType("user-1", { type: "PRODUCER" });

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(referrals.prepare).not.toHaveBeenCalled();
    expect(tokens.issuePair).toHaveBeenCalledTimes(1);
    // Nothing written: other devices stay signed in.
    expect(tokens.revokeAllForUser).not.toHaveBeenCalled();
    expect(pair.user.role).toBe("PRODUCER");
  });

  it("the same type on an older typed row fills its confirmation and account type", async () => {
    const { service, prisma, tokens } = makeDeps();
    prisma.user.findUniqueOrThrow
      .mockResolvedValueOnce(makeUser({ referralRedemption: null }))
      // Read again under the role-write lock.
      .mockResolvedValueOnce(makeUser({ referralRedemption: null }));
    typePendingReads(prisma, false);

    await service.setAccountType("user-1", { type: "TALENT" });

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { roleConfirmedAt: expect.any(Date), accountType: "ADULT_TALENT" },
    });
    expect(tokens.revokeAllForUser).toHaveBeenCalledWith("user-1");
  });

  describe("a typed TALENT redeems a referral code (no redemption yet)", () => {
    const CONFIRMED = new Date("2026-12-10T09:00:00Z");
    function typedTalent(overrides: Record<string, unknown> = {}) {
      return halfMadeUser({
        roleConfirmedAt: CONFIRMED,
        accountType: "ADULT_TALENT",
        referralRedemption: null,
        ...overrides,
      });
    }

    it("runs the first-time referral check, then takes one seat under the lock and reissues", async () => {
      const { service, prisma, referrals, tokens } = makeDeps();
      prisma.user.findUniqueOrThrow
        .mockResolvedValueOnce(typedTalent())
        .mockResolvedValueOnce(typedTalent());
      typePendingReads(prisma, false);
      referrals.prepare.mockResolvedValue(PLAN);

      const pair = await service.setAccountType(
        "user-1",
        { type: "TALENT", referralCode: "ONSET-7KQ4M2XA", deviceId: "dev-1" },
        { ip: "198.51.100.9" },
      );

      expect(referrals.prepare).toHaveBeenCalledWith({
        userId: "user-1",
        email: EMAIL,
        talentConfirmedAt: CONFIRMED,
        referralCode: "ONSET-7KQ4M2XA",
        deviceId: "dev-1",
        ip: "198.51.100.9",
      });
      expect(referrals.prepare.mock.invocationCallOrder[0]).toBeLessThan(
        prisma.$transaction.mock.invocationCallOrder[0],
      );
      expect(referrals.redeemInTx).toHaveBeenCalledTimes(1);
      expect(referrals.redeemInTx).toHaveBeenCalledWith(prisma, "user-1", PLAN);
      // The role and account type were already written: only the seat.
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(tokens.revokeAllForUser).toHaveBeenCalledWith("user-1");
      expect(pair.user.role).toBe("TALENT");
    });

    it("a refused code is the first-time refusal and writes nothing", async () => {
      const { service, prisma, referrals, tokens } = makeDeps();
      prisma.user.findUniqueOrThrow.mockResolvedValueOnce(typedTalent());
      typePendingReads(prisma, false);
      referrals.prepare.mockRejectedValue(new Error("REFERRAL_CODE_INVALID"));

      await expect(
        service.setAccountType("user-1", { type: "TALENT", referralCode: "X" }),
      ).rejects.toThrow("REFERRAL_CODE_INVALID");
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(referrals.redeemInTx).not.toHaveBeenCalled();
      expect(tokens.issuePair).not.toHaveBeenCalled();
      expect(tokens.revokeAllForUser).not.toHaveBeenCalled();
    });

    it("a seat lost under the lock with the switch on rolls back and answers the refusal", async () => {
      const { service, prisma, referrals, tokens } = makeDeps();
      prisma.user.findUniqueOrThrow
        .mockResolvedValueOnce(typedTalent())
        .mockResolvedValueOnce(typedTalent());
      typePendingReads(prisma, false);
      referrals.prepare.mockResolvedValue(PLAN);
      referrals.redeemInTx.mockRejectedValue(
        new Error("REFERRAL_CODE_INVALID"),
      );

      await expect(
        service.setAccountType("user-1", { type: "TALENT", referralCode: "X" }),
      ).rejects.toThrow("REFERRAL_CODE_INVALID");
      expect(tokens.issuePair).not.toHaveBeenCalled();
      expect(tokens.revokeAllForUser).not.toHaveBeenCalled();
    });

    it("a seat not taken (switch off, code used up) writes nothing and signs no one out", async () => {
      const { service, prisma, referrals, tokens } = makeDeps();
      prisma.user.findUniqueOrThrow
        .mockResolvedValueOnce(typedTalent())
        .mockResolvedValueOnce(typedTalent());
      typePendingReads(prisma, false);
      referrals.prepare.mockResolvedValue({ ...PLAN, required: false });
      referrals.redeemInTx.mockResolvedValue(false);

      await service.setAccountType("user-1", {
        type: "TALENT",
        referralCode: "X",
      });

      expect(tokens.issuePair).toHaveBeenCalledTimes(1);
      expect(tokens.revokeAllForUser).not.toHaveBeenCalled();
    });

    it("a redemption made meanwhile is read under the lock: no second seat", async () => {
      const { service, prisma, referrals, tokens } = makeDeps();
      prisma.user.findUniqueOrThrow
        .mockResolvedValueOnce(typedTalent())
        .mockResolvedValueOnce(
          typedTalent({ referralRedemption: { id: "red-1" } }),
        );
      typePendingReads(prisma, false);
      referrals.prepare.mockResolvedValue(PLAN);

      await service.setAccountType("user-1", {
        type: "TALENT",
        referralCode: "X",
      });

      expect(referrals.redeemInTx).not.toHaveBeenCalled();
      expect(tokens.revokeAllForUser).not.toHaveBeenCalled();
    });

    it("a role changed under the lock is ACCOUNT_TYPE_ALREADY_SET, nothing redeemed", async () => {
      const { service, prisma, referrals } = makeDeps();
      prisma.user.findUniqueOrThrow
        .mockResolvedValueOnce(typedTalent())
        .mockResolvedValueOnce(
          makeUser({
            role: "PRODUCER",
            roleConfirmedAt: CONFIRMED,
            accountType: "AGENT_CLIENT",
            referralRedemption: null,
          }),
        );
      typePendingReads(prisma, false);
      referrals.prepare.mockResolvedValue(PLAN);

      const err = await service
        .setAccountType("user-1", { type: "TALENT", referralCode: "X" })
        .catch((e: unknown) => e);

      expect(err).toBeInstanceOf(AccountTypeAlreadySetError);
      expect((err as AccountTypeAlreadySetError).params).toEqual({
        type: "PRODUCER",
      });
      expect(referrals.redeemInTx).not.toHaveBeenCalled();
    });

    it("unchanged without a code, with a redemption, or with a live profile", async () => {
      for (const [user, body, profile] of [
        [typedTalent(), { type: "TALENT" as const }, null],
        [typedTalent(), { type: "TALENT" as const, referralCode: "  " }, null],
        [
          typedTalent({ referralRedemption: { id: "red-1" } }),
          { type: "TALENT" as const, referralCode: "X" },
          null,
        ],
        [
          typedTalent({ talentProfile: { deletedAt: null } }),
          { type: "TALENT" as const, referralCode: "X" },
          { deletedAt: null },
        ],
      ] as const) {
        const { service, prisma, referrals, tokens } = makeDeps();
        prisma.user.findUniqueOrThrow.mockResolvedValueOnce(user);
        prisma.talentProfile.findUnique.mockResolvedValue(profile);
        typePendingReads(prisma, false);

        await service.setAccountType("user-1", body);

        expect(referrals.prepare).not.toHaveBeenCalled();
        expect(prisma.$transaction).not.toHaveBeenCalled();
        expect(tokens.issuePair).toHaveBeenCalledTimes(1);
        expect(tokens.revokeAllForUser).not.toHaveBeenCalled();
      }
    });
  });

  it("a different type is ACCOUNT_TYPE_ALREADY_SET with the current one", async () => {
    const { service, prisma, tokens } = makeDeps();
    prisma.user.findUniqueOrThrow.mockResolvedValueOnce(
      makeUser({ roleConfirmedAt: new Date(), referralRedemption: null }),
    );
    typePendingReads(prisma, false);

    const err = await service
      .setAccountType("user-1", { type: "PRODUCER" })
      .catch((e: unknown) => e);

    expect(err).toBeInstanceOf(AccountTypeAlreadySetError);
    expect((err as AccountTypeAlreadySetError).params).toEqual({
      type: "TALENT",
    });
    expect(tokens.issuePair).not.toHaveBeenCalled();
  });

  it("loses a race under the lock: no role write, answered from the winner's type", async () => {
    const { service, prisma, referrals } = makeDeps();
    prisma.user.findUniqueOrThrow
      .mockResolvedValueOnce(halfMadeUser({ referralRedemption: null }))
      .mockResolvedValueOnce(
        makeUser({
          role: "PRODUCER",
          roleConfirmedAt: new Date(),
          accountType: "AGENT_CLIENT",
        }),
      );
    // Typeless when read, typed once the lock is held.
    typePendingReads(prisma, true, false);
    referrals.prepare.mockResolvedValue(PLAN);

    await expect(
      service.setAccountType("user-1", { type: "TALENT", referralCode: "X" }),
    ).rejects.toBeInstanceOf(AccountTypeAlreadySetError);
    expect(referrals.redeemInTx).not.toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
  });
});

describe("UX phase B7: the GUARDIAN account type", () => {
  /** $queryRaw answers the type-pending reads in order; the locks get []. */
  function typePendingReads(
    prisma: ReturnType<typeof makeDeps>["prisma"],
    ...answers: boolean[]
  ): void {
    prisma.$queryRaw.mockImplementation((strings: TemplateStringsArray) =>
      Promise.resolve(
        strings.join("").includes('"typePending"')
          ? [{ typePending: answers.shift() ?? false }]
          : [],
      ),
    );
  }

  const guardianRow = (overrides: Record<string, unknown> = {}) =>
    makeUser({
      roleConfirmedAt: new Date(),
      accountType: "KID_TALENT",
      referralRedemption: null,
      ...overrides,
    });

  it("switch on: types a typeless account as a TALENT account of type KID_TALENT, without the referral seat", async () => {
    const { service, prisma, tokens, referrals } = makeDeps(true);
    prisma.user.findUniqueOrThrow
      .mockResolvedValueOnce(halfMadeUser({ referralRedemption: null }))
      .mockResolvedValueOnce({ roleConfirmedAt: null });
    typePendingReads(prisma, true, true);

    const pair = await service.setAccountType("user-1", {
      type: "GUARDIAN",
      referralCode: "ONSET-7KQ4M2XA",
    });

    expect(referrals.prepare).not.toHaveBeenCalled();
    expect(referrals.redeemInTx).not.toHaveBeenCalled();
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: expect.objectContaining({
        role: "TALENT",
        accountType: "KID_TALENT",
        roleConfirmedAt: expect.any(Date),
      }),
    });
    expect(tokens.issuePair).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", role: "TALENT" }),
    );
    expect(pair.user.guardian).toBe(true);
  });

  it("switch on: GUARDIAN again answers as the first time and writes nothing", async () => {
    const { service, prisma, tokens } = makeDeps(true);
    prisma.user.findUniqueOrThrow.mockResolvedValueOnce(guardianRow());
    typePendingReads(prisma, false);

    const pair = await service.setAccountType("user-1", { type: "GUARDIAN" });

    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(tokens.issuePair).toHaveBeenCalledTimes(1);
    expect(pair.user).toMatchObject({ role: "TALENT", guardian: true });
  });

  it("switch on: TALENT and GUARDIAN are different types of the same role", async () => {
    const guardian = makeDeps(true);
    guardian.prisma.user.findUniqueOrThrow.mockResolvedValueOnce(guardianRow());
    typePendingReads(guardian.prisma, false);
    const asTalent = await guardian.service
      .setAccountType("user-1", { type: "TALENT" })
      .catch((e: unknown) => e);
    expect(asTalent).toBeInstanceOf(AccountTypeAlreadySetError);
    expect((asTalent as AccountTypeAlreadySetError).params).toEqual({
      type: "GUARDIAN",
    });

    const adult = makeDeps(true);
    adult.prisma.user.findUniqueOrThrow.mockResolvedValueOnce(
      guardianRow({ accountType: "ADULT_TALENT" }),
    );
    typePendingReads(adult.prisma, false);
    const asGuardian = await adult.service
      .setAccountType("user-1", { type: "GUARDIAN" })
      .catch((e: unknown) => e);
    expect(asGuardian).toBeInstanceOf(AccountTypeAlreadySetError);
    expect((asGuardian as AccountTypeAlreadySetError).params).toEqual({
      type: "TALENT",
    });
  });

  // B7 review, finding 5: the onset backfill typed every legacy minor's own
  // account KID_TALENT. Such an account (TALENT, its own profile,
  // guardianSetupAt null) is not a guardian account, switch on.
  describe("B7 review: a legacy minor's own KID_TALENT account", () => {
    const LEGACY_PROFILE = { guardianSetupAt: null };

    it("switch on: TALENT answers as the first time; no guardian flag", async () => {
      const { service, prisma } = makeDeps(true);
      prisma.user.findUniqueOrThrow.mockResolvedValueOnce(guardianRow());
      prisma.talentProfile.findUnique.mockResolvedValue(LEGACY_PROFILE);
      typePendingReads(prisma, false);

      const pair = await service.setAccountType("user-1", { type: "TALENT" });

      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(pair.user.role).toBe("TALENT");
      expect(pair.user).not.toHaveProperty("guardian");
      expect(prisma.talentProfile.findUnique).toHaveBeenCalledWith({
        where: { userId: "user-1" },
        select: { guardianSetupAt: true },
      });
    });

    it("switch on: GUARDIAN is ACCOUNT_TYPE_ALREADY_SET with type TALENT", async () => {
      const { service, prisma } = makeDeps(true);
      prisma.user.findUniqueOrThrow.mockResolvedValueOnce(guardianRow());
      prisma.talentProfile.findUnique.mockResolvedValue(LEGACY_PROFILE);
      typePendingReads(prisma, false);

      const error = await service
        .setAccountType("user-1", { type: "GUARDIAN" })
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(AccountTypeAlreadySetError);
      expect((error as AccountTypeAlreadySetError).params).toEqual({
        type: "TALENT",
      });
    });

    it("switch on: a guardian account with its child's profile stays one", async () => {
      const { service, prisma } = makeDeps(true);
      prisma.user.findUniqueOrThrow.mockResolvedValueOnce(guardianRow());
      prisma.talentProfile.findUnique.mockResolvedValue({
        guardianSetupAt: new Date("2026-12-21T00:00:00Z"),
      });
      typePendingReads(prisma, false);

      const pair = await service.setAccountType("user-1", { type: "GUARDIAN" });
      expect(pair.user.guardian).toBe(true);
    });

    it("switch off: no profile read for the guardian rule", async () => {
      const { service, prisma } = makeDeps(false);
      prisma.user.findUniqueOrThrow.mockResolvedValueOnce(guardianRow());
      typePendingReads(prisma, false);

      await service.setAccountType("user-1", { type: "TALENT" });
      expect(prisma.talentProfile.findUnique).not.toHaveBeenCalled();
    });
  });

  it("switch off: an older KID_TALENT account keeps the TALENT answer and no guardian flag", async () => {
    const { service, prisma } = makeDeps(false);
    prisma.user.findUniqueOrThrow.mockResolvedValueOnce(guardianRow());
    typePendingReads(prisma, false);

    const pair = await service.setAccountType("user-1", { type: "TALENT" });

    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(pair.user.role).toBe("TALENT");
    expect(pair.user).not.toHaveProperty("guardian");
  });
});

describe("toTokenUser — TokenPair.user on every mobile token answer", () => {
  const base = {
    id: "user-1",
    role: "TALENT",
    roleConfirmedAt: new Date("2026-12-01T00:00:00Z"),
    locale: "en",
    fullName: "Mona Zaki",
    emailVerifiedAt: null,
    emailVerificationRequired: false,
    // UX phase B4: every row has a plan; FREE and never changed by default.
    plan: "FREE",
    planChangedAt: null,
  };

  it("carries the stored email, and null for a phone-only account", () => {
    expect(
      toTokenUser(
        { ...base, email: "mona@example.com" } as never,
        false,
        false,
      ),
    ).toEqual({
      id: "user-1",
      role: "TALENT",
      roleConfirmed: true,
      locale: "en",
      fullName: "Mona Zaki",
      email: "mona@example.com",
      emailVerified: true,
      plan: "FREE",
      planChangedAt: null,
    });
    expect(
      toTokenUser(
        {
          ...base,
          email: null,
          phone: "+201000000010",
          roleConfirmedAt: null,
          fullName: null,
        } as never,
        true,
        false,
      ),
    ).toEqual({
      id: "user-1",
      role: "TALENT",
      roleConfirmed: false,
      locale: "en",
      fullName: null,
      email: null,
      emailVerified: true,
      plan: "FREE",
      planChangedAt: null,
    });
  });

  // UX phase B4: the plan rides every mobile token answer.
  it("carries the plan and when it last changed", () => {
    expect(
      toTokenUser(
        {
          id: "user-1",
          role: "PRODUCER",
          roleConfirmedAt: new Date("2026-12-01T00:00:00Z"),
          locale: "ar",
          fullName: "Mona Zaki",
          email: null,
          plan: "PRO",
          planChangedAt: new Date("2026-12-21T10:00:00.000Z"),
        } as never,
        false,
        false,
      ),
    ).toMatchObject({
      plan: "PRO",
      planChangedAt: "2026-12-21T10:00:00.000Z",
    });
  });

  it("UX phase B1: roleConfirmed is false exactly while the account has no type", () => {
    // A row from before the confirmation stamp, with a profile: typed.
    const legacy = { ...base, roleConfirmedAt: null } as never;
    expect(toTokenUser(legacy, false, false).roleConfirmed).toBe(true);
    expect(toTokenUser(base as never, true, false).roleConfirmed).toBe(false);
  });

  it("UX phase B1: emailVerified is false only for an unproven address that must be proven", () => {
    const must = { ...base, emailVerificationRequired: true };
    expect(toTokenUser(must as never, false, false).emailVerified).toBe(false);
    expect(
      toTokenUser(
        { ...must, emailVerifiedAt: new Date("2026-12-21T00:00:00Z") } as never,
        false,
        false,
      ).emailVerified,
    ).toBe(true);
    // Accounts from before (and every email-code, Apple or Google one).
    expect(toTokenUser(base as never, false, false).emailVerified).toBe(true);
  });

  it("UX phase B7: guardian is present only on a guardian account with the switch on", () => {
    const kid = { ...base, accountType: "KID_TALENT" } as never;
    expect(toTokenUser(kid, false, true).guardian).toBe(true);
    expect(toTokenUser(kid, false, false)).not.toHaveProperty("guardian");
    expect(
      toTokenUser(
        { ...base, accountType: "ADULT_TALENT" } as never,
        false,
        true,
      ),
    ).not.toHaveProperty("guardian");
    expect(
      toTokenUser(
        { ...base, role: "PRODUCER", accountType: "KID_TALENT" } as never,
        false,
        true,
      ),
    ).not.toHaveProperty("guardian");
  });

  // B7 review, finding 5: whether a KID_TALENT account is a guardian's.
  it("UX phase B7: isGuardianAccount spares a legacy minor's own account", () => {
    const kid = { role: "TALENT", accountType: "KID_TALENT" } as const;
    expect(isGuardianAccount(kid, null)).toBe(true);
    expect(isGuardianAccount(kid, { guardianSetupAt: new Date() })).toBe(true);
    expect(isGuardianAccount(kid, { guardianSetupAt: null })).toBe(false);
    expect(
      isGuardianAccount({ ...kid, accountType: "ADULT_TALENT" }, null),
    ).toBe(false);
    expect(isGuardianAccount({ ...kid, role: "PRODUCER" }, null)).toBe(false);
  });

  it("UX phase B7: guardianSessionFlag reads the profile only on, and only for KID_TALENT", async () => {
    const findUnique = jest.fn().mockResolvedValue({ guardianSetupAt: null });
    const db = { talentProfile: { findUnique } } as never;
    const kid = {
      id: "u1",
      role: "TALENT",
      accountType: "KID_TALENT",
    } as const;

    expect(await guardianSessionFlag(db, kid, false)).toBe(false);
    expect(
      await guardianSessionFlag(
        db,
        { ...kid, accountType: "ADULT_TALENT" },
        true,
      ),
    ).toBe(false);
    expect(findUnique).not.toHaveBeenCalled();

    expect(await guardianSessionFlag(db, kid, true)).toBe(false);
    findUnique.mockResolvedValue(null);
    expect(await guardianSessionFlag(db, kid, true)).toBe(true);
    expect(findUnique).toHaveBeenCalledTimes(2);
  });

  it("refresh answers the user row as it is now, not as the token claims", async () => {
    const { service, prisma, tokens } = makeDeps();
    tokens.rotate.mockResolvedValue({
      ...PAIR,
      userId: "user-1",
      role: "TALENT",
    });
    prisma.user.findUniqueOrThrow.mockResolvedValue(
      makeUser({ fullName: "Named Later", email: "sara@demo.on-set.app" }),
    );

    const pair = await service.refresh({ refreshToken: "r" });

    expect(prisma.user.findUniqueOrThrow).toHaveBeenCalledWith({
      where: { id: "user-1" },
    });
    expect(pair.user).toMatchObject({
      fullName: "Named Later",
      email: "sara@demo.on-set.app",
    });
  });
});
