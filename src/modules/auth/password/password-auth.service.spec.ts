import type { User } from "@prisma/client";

import type { AppConfigService } from "../../../config/config.service";
import type { PrismaService } from "../../../infra/prisma/prisma.service";
import type { AuthService } from "../auth.service";
import type { EmailPort } from "../ports/email.port";
import { AuthBusyError } from "../../../common/errors/domain-errors";
import {
  SessionVersionChangedError,
  type TokenService,
} from "../tokens/token.service";

import type { PasswordHasher } from "./password-hasher";
import { PasswordAuthService } from "./password-auth.service";

/** forgot() answers after 50 ms here instead of a second. */
class QuickPasswordAuthService extends PasswordAuthService {
  protected override readonly forgotAnswerAfterMs = 50;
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
    user: { findUnique: jest.fn().mockResolvedValue(null) },
    authRateLimit: { findUnique: jest.fn().mockResolvedValue(null) },
    // consumeAuthRateLimit's upsert: under every limit by default.
    $queryRaw: jest
      .fn()
      .mockResolvedValue([{ count: 1, windowStart: new Date() }]),
    // refundAuthRateLimit.
    $executeRaw: jest.fn().mockResolvedValue(1),
    passwordResetToken: {
      create: jest.fn().mockResolvedValue({ id: "prt-1" }),
      delete: jest.fn().mockResolvedValue({}),
    },
  };
  const hasher = {
    hash: jest.fn().mockResolvedValue("scrypt$new"),
    verifyOrDummy: jest.fn().mockResolvedValue(false),
  };
  const auth = { issueSession: jest.fn().mockResolvedValue(PAIR) };
  const email = {
    sendLoginCode: jest.fn(),
    sendPasswordReset: jest.fn().mockResolvedValue(undefined),
  };
  const config = {
    passwordReset: { urlBase: "https://on-set.app/reset-password" },
  };
  const service = new QuickPasswordAuthService(
    prisma as unknown as PrismaService,
    auth as unknown as AuthService,
    {} as TokenService,
    hasher as unknown as PasswordHasher,
    config as unknown as AppConfigService,
    email as unknown as EmailPort,
  );
  return { service, prisma, hasher, auth, email };
}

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
      { sessionVersion: 4 },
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
  it("sends the reset link in the account's own language", async () => {
    const { service, prisma, email } = makeDeps();
    prisma.user.findUnique.mockResolvedValue({
      ...makeUser({ locale: "ar" }),
      authIdentities: [],
    });

    await service.forgot({ email: "mona@example.com", locale: "en" });

    expect(email.sendPasswordReset).toHaveBeenCalledWith({
      to: "mona@example.com",
      link: expect.stringMatching(
        /^https:\/\/on-set\.app\/reset-password\?token=[A-Za-z0-9_-]{43}$/,
      ),
      locale: "ar",
      expiresInMinutes: 60,
    });
    // Only the hash is stored.
    const stored = prisma.passwordResetToken.create.mock.calls[0][0].data;
    const link = email.sendPasswordReset.mock.calls[0][0].link as string;
    expect(stored.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(link).not.toContain(stored.tokenHash);
  });

  it("sends nothing to an Apple/Google-only account, an admin or a deleted one", async () => {
    const { service, prisma, email } = makeDeps();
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
    expect(email.sendPasswordReset).not.toHaveBeenCalled();
    expect(prisma.passwordResetToken.create).not.toHaveBeenCalled();
  });

  it("review 6: answers after the same delay whether or not there is an account, and a slow email finishes after", async () => {
    const { service, prisma, email } = makeDeps();
    const timed = async () => {
      const started = Date.now();
      await service.forgot({ email: "mona@example.com" });
      return Date.now() - started;
    };

    prisma.user.findUnique.mockResolvedValue(null);
    expect(await timed()).toBeGreaterThanOrEqual(45);

    let sent!: () => void;
    email.sendPasswordReset.mockImplementation(
      () => new Promise<void>((resolve) => (sent = resolve)),
    );
    prisma.user.findUnique.mockResolvedValue({
      ...makeUser(),
      authIdentities: [],
    });
    const took = await timed();
    expect(took).toBeGreaterThanOrEqual(45);
    expect(took).toBeLessThan(1_000);
    // Answered while the email was still on its way.
    expect(email.sendPasswordReset).toHaveBeenCalledTimes(1);
    sent();
  });

  it("logs, never throws, when the work behind the answer fails", async () => {
    const { service, prisma } = makeDeps();
    prisma.user.findUnique.mockRejectedValue(new Error("db down"));
    await expect(
      service.forgot({ email: "mona@example.com" }),
    ).resolves.toBeUndefined();
  });

  it("still answers (no error) and drops the token when the email fails", async () => {
    const { service, prisma, email } = makeDeps();
    prisma.user.findUnique.mockResolvedValue({
      ...makeUser(),
      authIdentities: [],
    });
    email.sendPasswordReset.mockRejectedValue(new Error("down"));

    await expect(
      service.forgot({ email: "mona@example.com" }),
    ).resolves.toBeUndefined();
    expect(prisma.passwordResetToken.delete).toHaveBeenCalledWith({
      where: { id: "prt-1" },
    });
  });
});
