import type { User } from "@prisma/client";

import type { PrismaService } from "../../../infra/prisma/prisma.service";
import type { AccountCodeService } from "../account-code/account-code.service";
import type { AuthService } from "../auth.service";
import { AuthBusyError } from "../../../common/errors/domain-errors";
import {
  SessionVersionChangedError,
  type TokenService,
} from "../tokens/token.service";

import type { PasswordHasher } from "./password-hasher";
import { PasswordAuthService } from "./password-auth.service";

/**
 * forgot() answers after 50 ms here instead of a second, and a refused reset
 * by code after 10 ms instead of half a second.
 */
class QuickPasswordAuthService extends PasswordAuthService {
  protected override readonly forgotAnswerAfterMs = 50;
  protected override readonly resetRefusalAfterMs = 10;
}

const PAIR = { accessToken: "a", refreshToken: "r" };

function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: "user-1",
    email: "mona@example.com",
    role: "TALENT",
    passwordHash: null,
    emailVerifiedAt: new Date("2026-11-01T00:00:00Z"),
    deletedAt: null,
    locale: "ar",
    ...overrides,
  } as User;
}

function makeDeps() {
  const prisma = {
    user: {
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest
        .fn()
        .mockImplementation(({ where, data }) =>
          Promise.resolve(makeUser({ id: where.id, ...data })),
        ),
    },
    authRateLimit: { findUnique: jest.fn().mockResolvedValue(null) },
    // consumeAuthRateLimit's upsert: under every limit by default.
    $queryRaw: jest
      .fn()
      .mockResolvedValue([{ count: 1, windowStart: new Date() }]),
    // refundAuthRateLimit.
    $executeRaw: jest.fn().mockResolvedValue(1),
    passwordResetToken: {
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    accountCode: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    authIdentity: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
    fn(prisma),
  );
  const hasher = {
    hash: jest.fn().mockResolvedValue("scrypt$new"),
    verifyOrDummy: jest.fn().mockResolvedValue(false),
  };
  const auth = {
    issueSession: jest.fn().mockResolvedValue(PAIR),
    // Update 5: past the restore week by default (ACCOUNT_LOCKED).
    restoreOrLock: jest.fn(async (_user: unknown, locked: () => Error) => {
      throw locked();
    }),
  };
  const tokens = {
    revokeAllSessionsForUser: jest.fn().mockResolvedValue(undefined),
  };
  const codes = {
    send: jest.fn().mockResolvedValue({ sent: true }),
    check: jest.fn().mockResolvedValue({ ok: true, codeHash: CODE_HASH }),
    release: jest.fn().mockResolvedValue(undefined),
    consume: jest.fn().mockResolvedValue(true),
  };
  const service = new QuickPasswordAuthService(
    prisma as unknown as PrismaService,
    auth as unknown as AuthService,
    tokens as unknown as TokenService,
    hasher as unknown as PasswordHasher,
    codes as unknown as AccountCodeService,
  );
  return { service, prisma, hasher, auth, tokens, codes };
}

const CODE_HASH = "hmac-of-code";

const INVALID = { code: "INVALID_CREDENTIALS", status: 401 };

describe("PasswordAuthService.login — one answer, one timing path", () => {
  it.each([
    ["an unknown email", null],
    ["an Apple/Google or email-code account with no password", makeUser()],
    ["an admin", makeUser({ role: "ADMIN", passwordHash: "scrypt$admin" })],
    [
      "a deleted account without a password",
      makeUser({ deletedAt: new Date() }),
    ],
  ])(
    "answers 401 INVALID_CREDENTIALS for %s, after a dummy verify",
    async (_, user) => {
      const { service, prisma, hasher, auth } = makeDeps();
      prisma.user.findUnique.mockResolvedValue(user);

      const err = await service
        .login({ email: "mona@example.com", password: "whatever-1" })
        .catch((e: unknown) => e);

      expect(err).toMatchObject(INVALID);
      expect((err as { params?: unknown }).params).toEqual({});
      expect(hasher.verifyOrDummy).toHaveBeenCalledWith("whatever-1", null);
      expect(auth.issueSession).not.toHaveBeenCalled();
    },
  );

  it("answers the same for a wrong password", async () => {
    const { service, prisma, hasher } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(
      makeUser({ passwordHash: "scrypt$real" }),
    );

    await expect(
      service.login({ email: "mona@example.com", password: "wrong-pass" }),
    ).rejects.toMatchObject(INVALID);
    expect(hasher.verifyOrDummy).toHaveBeenCalledWith(
      "wrong-pass",
      "scrypt$real",
    );
  });

  it("signs in with the right password; a deleted account learns it is locked", async () => {
    const { service, prisma, hasher, auth } = makeDeps();
    hasher.verifyOrDummy.mockResolvedValue(true);
    prisma.user.findUnique.mockResolvedValue(
      makeUser({ passwordHash: "scrypt$real" }),
    );
    await expect(
      service.login({ email: "mona@example.com", password: "right-pass" }),
    ).resolves.toBe(PAIR);
    expect(auth.issueSession.mock.calls[0][2]).toBe(false);

    prisma.user.findUnique.mockResolvedValue(
      makeUser({ passwordHash: "scrypt$real", deletedAt: new Date() }),
    );
    await expect(
      service.login({ email: "mona@example.com", password: "right-pass" }),
    ).rejects.toMatchObject({ code: "ACCOUNT_LOCKED", status: 403 });
  });
});

describe("PasswordAuthService.login — the failure budget and the session version (review 3, 4)", () => {
  /** The SQL of a $queryRaw / $executeRaw tagged call, and its values. */
  const sqlOf = (call: unknown[]) => (call[0] as string[]).join("?");

  it("takes the address's failure slot before checking the password, and keeps it on a failure", async () => {
    const { service, prisma, hasher } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(
      makeUser({ passwordHash: "scrypt$real" }),
    );

    await expect(
      service.login({ email: "mona@example.com", password: "wrong-pass" }),
    ).rejects.toMatchObject(INVALID);

    const consumes = prisma.$queryRaw.mock.calls.filter((call) =>
      (call as unknown[]).includes("password-login:email:mona@example.com"),
    );
    expect(consumes).toHaveLength(1);
    const consumedAt =
      prisma.$queryRaw.mock.invocationCallOrder[
        prisma.$queryRaw.mock.calls.indexOf(consumes[0])
      ];
    expect(consumedAt).toBeLessThan(
      hasher.verifyOrDummy.mock.invocationCallOrder[0],
    );
    expect(prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it("checks no password once the budget is spent", async () => {
    const { service, prisma, hasher } = makeDeps();
    prisma.$queryRaw.mockResolvedValue([
      { count: 11, windowStart: new Date() },
    ]);

    await expect(
      service.login({ email: "mona@example.com", password: "right-pass" }),
    ).rejects.toMatchObject({ code: "OTP_TOO_MANY_ATTEMPTS", status: 429 });
    expect(hasher.verifyOrDummy).not.toHaveBeenCalled();
  });

  it("gives the slot back on a success, a locked account and AUTH_BUSY", async () => {
    const { service, prisma, hasher } = makeDeps();
    hasher.verifyOrDummy.mockResolvedValue(true);
    const login = () =>
      service
        .login({ email: "mona@example.com", password: "right-pass" })
        .catch((e: unknown) => e);

    prisma.user.findUnique.mockResolvedValue(
      makeUser({ passwordHash: "scrypt$real" }),
    );
    await login();
    prisma.user.findUnique.mockResolvedValue(
      makeUser({ passwordHash: "scrypt$real", deletedAt: new Date() }),
    );
    await login();
    hasher.verifyOrDummy.mockRejectedValue(
      new AuthBusyError("Server busy", "Try again in a moment."),
    );
    expect(await login()).toMatchObject({ code: "AUTH_BUSY", status: 503 });

    expect(prisma.$executeRaw).toHaveBeenCalledTimes(3);
    for (const call of prisma.$executeRaw.mock.calls) {
      expect(sqlOf(call)).toMatch(/GREATEST\("count" - 1, 0\)/);
      expect(call).toContain("password-login:email:mona@example.com");
    }
  });

  it("issues the pair at the session version read with the hash", async () => {
    const { service, prisma, hasher, auth } = makeDeps();
    hasher.verifyOrDummy.mockResolvedValue(true);
    prisma.user.findUnique.mockResolvedValue(
      makeUser({ passwordHash: "scrypt$real", sessionVersion: 4 }),
    );

    await service.login({ email: "mona@example.com", password: "right-pass" });

    expect(auth.issueSession).toHaveBeenCalledWith(
      expect.objectContaining({ id: "user-1" }),
      {},
      false,
      { sessionVersion: 4, accountRestored: false },
    );
  });

  it("answers INVALID_CREDENTIALS when a reset committed after the password was checked", async () => {
    const { service, prisma, hasher, auth } = makeDeps();
    hasher.verifyOrDummy.mockResolvedValue(true);
    prisma.user.findUnique.mockResolvedValue(
      makeUser({ passwordHash: "scrypt$old", sessionVersion: 0 }),
    );
    auth.issueSession.mockRejectedValue(new SessionVersionChangedError());

    await expect(
      service.login({ email: "mona@example.com", password: "old-pass" }),
    ).rejects.toMatchObject(INVALID);
  });
});

describe("PasswordAuthService.forgot", () => {
  it("sends a reset code in the account's own language", async () => {
    const { service, prisma, codes } = makeDeps();
    prisma.user.findUnique.mockResolvedValue({
      ...makeUser({ locale: "ar" }),
      authIdentities: [],
    });

    await service.forgot({ email: "mona@example.com", locale: "en" });

    expect(codes.send).toHaveBeenCalledWith(
      { id: "user-1", email: "mona@example.com", locale: "ar" },
      "PASSWORD_RESET",
    );
  });

  it("sends nothing to an Apple/Google-only account, an admin or a deleted one", async () => {
    const { service, prisma, codes } = makeDeps();
    const at = new Date();
    for (const user of [
      {
        ...makeUser({ emailVerifiedAt: at }),
        authIdentities: [{ provider: "APPLE", createdAt: at }],
      },
      { ...makeUser({ role: "ADMIN" }), authIdentities: [] },
      { ...makeUser({ deletedAt: at }), authIdentities: [] },
    ]) {
      prisma.user.findUnique.mockResolvedValue(user);
      await expect(
        service.forgot({ email: "mona@example.com" }),
      ).resolves.toBeUndefined();
    }
    expect(codes.send).not.toHaveBeenCalled();
  });

  it("review 6: answers after the same delay whether or not there is an account, and a slow email finishes after", async () => {
    const { service, prisma, codes } = makeDeps();
    const timed = async () => {
      const started = Date.now();
      await service.forgot({ email: "mona@example.com" });
      return Date.now() - started;
    };

    prisma.user.findUnique.mockResolvedValue(null);
    expect(await timed()).toBeGreaterThanOrEqual(45);

    let sent!: (value: { sent: true }) => void;
    codes.send.mockImplementation(
      () => new Promise((resolve) => (sent = resolve)),
    );
    prisma.user.findUnique.mockResolvedValue({
      ...makeUser(),
      authIdentities: [],
    });
    const took = await timed();
    expect(took).toBeGreaterThanOrEqual(45);
    expect(took).toBeLessThan(1_000);
    // Answered while the email was still on its way.
    expect(codes.send).toHaveBeenCalledTimes(1);
    sent({ sent: true });
  });

  it("answers the same inside the resend cooldown (nothing new is sent)", async () => {
    const { service, prisma, codes } = makeDeps();
    prisma.user.findUnique.mockResolvedValue({
      ...makeUser(),
      authIdentities: [],
    });
    codes.send.mockResolvedValue({ sent: false, retryAfterSeconds: 12 });

    await expect(
      service.forgot({ email: "mona@example.com" }),
    ).resolves.toBeUndefined();
  });

  it("logs, never throws, when the work behind the answer fails", async () => {
    const { service, prisma, codes } = makeDeps();
    prisma.user.findUnique.mockRejectedValue(new Error("db down"));
    await expect(
      service.forgot({ email: "mona@example.com" }),
    ).resolves.toBeUndefined();

    prisma.user.findUnique.mockResolvedValue({
      ...makeUser(),
      authIdentities: [],
    });
    codes.send.mockRejectedValue(new Error("email down"));
    await expect(
      service.forgot({ email: "mona@example.com" }),
    ).resolves.toBeUndefined();
  });
});

describe("PasswordAuthService.reset — UX phase B1, by code", () => {
  const INPUT = {
    email: "mona@example.com",
    code: "123456",
    newPassword: "a-new-password",
  };
  const RESET_CODE_INVALID = { code: "RESET_CODE_INVALID", status: 400 };

  it("checks the password policy first: a weak password spends no attempt", async () => {
    const { service, prisma, codes } = makeDeps();

    await expect(
      service.reset({ ...INPUT, newPassword: "short" }),
    ).rejects.toMatchObject({ code: "WEAK_PASSWORD" });
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(codes.check).not.toHaveBeenCalled();
  });

  it.each([
    ["an unknown address", null],
    ["an admin", makeUser({ role: "ADMIN" })],
  ])(
    "answers RESET_CODE_INVALID for %s, after the same attempt statement",
    async (_, user) => {
      const { service, prisma, codes, hasher } = makeDeps();
      prisma.user.findUnique.mockResolvedValue(user);

      await expect(service.reset(INPUT)).rejects.toMatchObject(
        RESET_CODE_INVALID,
      );
      // The wrong-code budget is keyed by the address typed.
      expect(codes.check).toHaveBeenCalledWith(
        { userId: "", address: "mona@example.com" },
        "PASSWORD_RESET",
        "123456",
      );
      expect(hasher.hash).not.toHaveBeenCalled();
    },
  );

  it.each(["INVALID", "EXPIRED", "TOO_MANY_ATTEMPTS"] as const)(
    "answers RESET_CODE_INVALID for a %s code",
    async (reason) => {
      const { service, prisma, codes, auth } = makeDeps();
      prisma.user.findUnique.mockResolvedValue(makeUser());
      codes.check.mockResolvedValue({ ok: false, reason });

      await expect(service.reset(INPUT)).rejects.toMatchObject(
        RESET_CODE_INVALID,
      );
      expect(auth.issueSession).not.toHaveBeenCalled();
    },
  );

  it("refuses no sooner than the refusal pad, whatever the address", async () => {
    const { service, prisma, codes } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(makeUser());
    codes.check.mockResolvedValue({ ok: false, reason: "INVALID" });

    const started = Date.now();
    await expect(service.reset(INPUT)).rejects.toMatchObject(
      RESET_CODE_INVALID,
    );
    expect(Date.now() - started).toBeGreaterThanOrEqual(9);
    expect(codes.check).toHaveBeenCalledWith(
      { userId: "user-1", address: "mona@example.com" },
      "PASSWORD_RESET",
      "123456",
    );
  });

  it("uses up a correct code on a deleted account and names the lock", async () => {
    const { service, prisma, codes, hasher } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(
      makeUser({ deletedAt: new Date() }),
    );

    await expect(service.reset(INPUT)).rejects.toMatchObject({
      code: "ACCOUNT_LOCKED",
    });
    expect(codes.consume).toHaveBeenCalledWith(
      prisma,
      "user-1",
      "PASSWORD_RESET",
      CODE_HASH,
    );
    expect(hasher.hash).not.toHaveBeenCalled();
  });

  it("gives the attempt back when the hasher is busy", async () => {
    const { service, prisma, codes, hasher } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(makeUser());
    hasher.hash.mockRejectedValue(new AuthBusyError("busy"));

    await expect(service.reset(INPUT)).rejects.toBeInstanceOf(AuthBusyError);
    expect(codes.release).toHaveBeenCalledWith(
      "user-1",
      "PASSWORD_RESET",
      CODE_HASH,
    );
    expect(codes.consume).not.toHaveBeenCalled();
  });

  it("answers RESET_CODE_INVALID when a parallel reset used the code first", async () => {
    const { service, prisma, codes, tokens } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(makeUser());
    codes.consume.mockResolvedValue(false);

    await expect(service.reset(INPUT)).rejects.toMatchObject(
      RESET_CODE_INVALID,
    );
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(tokens.revokeAllSessionsForUser).not.toHaveBeenCalled();
  });

  it("sets the password, moves the session version, kills links and the verification code, ends every session", async () => {
    const { service, prisma, tokens, auth } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(makeUser());

    await expect(service.reset(INPUT)).resolves.toBe(PAIR);

    expect(prisma.passwordResetToken.updateMany).toHaveBeenCalledWith({
      where: { userId: "user-1", usedAt: null },
      data: { usedAt: expect.any(Date) },
    });
    expect(prisma.accountCode.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", purpose: "EMAIL_VERIFICATION" },
    });
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { passwordHash: "scrypt$new", sessionVersion: { increment: 1 } },
    });
    expect(tokens.revokeAllSessionsForUser).toHaveBeenCalledWith("user-1");
    expect(auth.issueSession).toHaveBeenCalledWith(
      expect.objectContaining({ id: "user-1" }),
      {},
      false,
      { accountRestored: false },
    );
  });

  it("proves an unproven address with the takeover guard", async () => {
    const { service, prisma } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(
      makeUser({ emailVerifiedAt: null }),
    );

    await service.reset(INPUT);

    expect(prisma.authIdentity.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", emailVerified: false },
    });
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: {
        emailVerifiedAt: expect.any(Date),
        passwordHash: "scrypt$new",
        sessionVersion: { increment: 1 },
      },
    });
  });
});
