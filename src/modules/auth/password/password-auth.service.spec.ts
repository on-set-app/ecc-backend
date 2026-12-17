import type { User } from "@prisma/client";

import type { AppConfigService } from "../../../config/config.service";
import type { PrismaService } from "../../../infra/prisma/prisma.service";
import type { AuthService } from "../auth.service";
import type { EmailPort } from "../ports/email.port";
import type { TokenService } from "../tokens/token.service";

import type { PasswordHasher } from "./password-hasher";
import { PasswordAuthService } from "./password-auth.service";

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
    $queryRaw: jest
      .fn()
      .mockResolvedValue([{ count: 1, windowStart: new Date() }]),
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
  const service = new PasswordAuthService(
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
