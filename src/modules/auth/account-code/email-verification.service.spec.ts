import type { User } from "@prisma/client";

import type { PrismaService } from "../../../infra/prisma/prisma.service";
import type { AuthService } from "../auth.service";
import { RATE_LIMIT_SCOPES } from "../otp/otp.constants";
import type { TokenService } from "../tokens/token.service";

import {
  VERIFY_SEND_PER_USER_PER_DAY,
  VERIFY_SEND_PER_USER_PER_HOUR,
} from "./account-code.constants";
import type { AccountCodeService } from "./account-code.service";
import { EmailVerificationService } from "./email-verification.service";

// =============================================================================
// UX phase B1 — EmailVerificationService on mocks: which answer each code
// result gives, what a proof writes, and when it ends the other sessions.
// The statements themselves run on Postgres in ux-signin.spec.ts.
// =============================================================================

const PAIR = { accessToken: "a", refreshToken: "r", expiresIn: 900 };
const CODE_HASH = "hash-of-the-code";

function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: "user-1",
    email: "mona@example.com",
    role: "TALENT",
    passwordHash: "scrypt$old",
    emailVerifiedAt: null,
    emailVerificationRequired: true,
    deletedAt: null,
    locale: "en",
    sessionVersion: 0,
    ...overrides,
  } as User;
}

function makeDeps(user: User = makeUser()) {
  const prisma = {
    user: {
      findUniqueOrThrow: jest.fn().mockResolvedValue(user),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn().mockResolvedValue(user),
    },
    authIdentity: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    // consumeAuthRateLimit's upsert: under every limit by default.
    $queryRaw: jest
      .fn()
      .mockResolvedValue([{ count: 1, windowStart: new Date() }]),
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
    fn(prisma),
  );
  const codes = {
    cooldownLeft: jest.fn().mockResolvedValue(0),
    send: jest.fn().mockResolvedValue({ sent: true }),
    check: jest.fn().mockResolvedValue({ ok: true, codeHash: CODE_HASH }),
    consume: jest.fn().mockResolvedValue(true),
  };
  const auth = { issueSession: jest.fn().mockResolvedValue(PAIR) };
  const tokens = {
    revokeAllSessionsForUser: jest.fn().mockResolvedValue(undefined),
  };
  const service = new EmailVerificationService(
    prisma as unknown as PrismaService,
    codes as unknown as AccountCodeService,
    auth as unknown as AuthService,
    tokens as unknown as TokenService,
  );
  return { service, prisma, codes, auth, tokens };
}

/** The keys consumeAuthRateLimit counted, in order. */
function countedKeys(prisma: ReturnType<typeof makeDeps>["prisma"]): string[] {
  return prisma.$queryRaw.mock.calls.map((call: unknown[]) =>
    String(call.find((v) => typeof v === "string" && v.includes(":"))),
  );
}

describe("EmailVerificationService.send — UX phase B1", () => {
  it.each([
    ["verified", makeUser({ emailVerifiedAt: new Date() })],
    ["not required", makeUser({ emailVerificationRequired: false })],
    ["without an address", makeUser({ email: null })],
  ])("answers EMAIL_ALREADY_VERIFIED for an account %s", async (_, user) => {
    const { service, codes } = makeDeps(user);

    await expect(service.send("user-1")).rejects.toMatchObject({
      code: "EMAIL_ALREADY_VERIFIED",
      status: 409,
    });
    expect(codes.send).not.toHaveBeenCalled();
  });

  it("inside the cooldown names it and counts nothing", async () => {
    const { service, prisma, codes } = makeDeps();
    codes.cooldownLeft.mockResolvedValue(12);

    await expect(
      service.send("user-1", { ip: "203.0.113.9" }),
    ).rejects.toMatchObject({
      code: "OTP_RESEND_COOLDOWN",
      params: { retryAfterSeconds: 12 },
    });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(codes.send).not.toHaveBeenCalled();
  });

  it("counts the IP, the account's hour and the account's day, then sends", async () => {
    const { service, prisma, codes } = makeDeps();

    await service.send("user-1", { ip: "203.0.113.9" });

    expect(countedKeys(prisma)).toEqual([
      expect.stringMatching(`^${RATE_LIMIT_SCOPES.VERIFY_SEND_IP}:`),
      `${RATE_LIMIT_SCOPES.VERIFY_SEND_USER}:user-1`,
      `${RATE_LIMIT_SCOPES.VERIFY_SEND_USER_DAY}:user-1`,
    ]);
    expect(codes.send).toHaveBeenCalledWith(
      { id: "user-1", email: "mona@example.com", locale: "en" },
      "EMAIL_VERIFICATION",
    );
  });

  it.each([
    ["hour", 1, VERIFY_SEND_PER_USER_PER_HOUR],
    ["day", 2, VERIFY_SEND_PER_USER_PER_DAY],
  ])(
    "refuses with 429 once the account's %s is spent, before sending",
    async (_, call, limit) => {
      const { service, prisma, codes } = makeDeps();
      prisma.$queryRaw
        .mockResolvedValueOnce([{ count: 1, windowStart: new Date() }])
        .mockResolvedValueOnce([
          { count: call === 1 ? limit + 1 : 1, windowStart: new Date() },
        ])
        .mockResolvedValueOnce([
          { count: call === 2 ? limit + 1 : 1, windowStart: new Date() },
        ]);

      await expect(
        service.send("user-1", { ip: "203.0.113.9" }),
      ).rejects.toMatchObject({ code: "OTP_TOO_MANY_ATTEMPTS", status: 429 });
      expect(codes.send).not.toHaveBeenCalled();
    },
  );

  it("a send the cooldown beat by a hair answers the cooldown", async () => {
    const { service, codes } = makeDeps();
    codes.send.mockResolvedValue({ sent: false, retryAfterSeconds: 29 });

    await expect(service.send("user-1")).rejects.toMatchObject({
      code: "OTP_RESEND_COOLDOWN",
      params: { retryAfterSeconds: 29 },
    });
  });
});

describe("EmailVerificationService.check — UX phase B1", () => {
  it("answers success for a verified account without looking at the code", async () => {
    const { service, codes } = makeDeps(
      makeUser({ emailVerifiedAt: new Date() }),
    );

    await expect(service.check("user-1", "000000")).resolves.toEqual({
      emailVerified: true,
    });
    expect(codes.check).not.toHaveBeenCalled();
  });

  it("keys the wrong-code budget by the account's own address", async () => {
    const { service, codes } = makeDeps();

    await service.check("user-1", "123456");

    expect(codes.check).toHaveBeenCalledWith(
      { userId: "user-1", address: "mona@example.com" },
      "EMAIL_VERIFICATION",
      "123456",
    );
  });

  it.each([
    ["INVALID", "OTP_INVALID"],
    ["TOO_MANY_ATTEMPTS", "OTP_TOO_MANY_ATTEMPTS"],
    ["EXPIRED", "OTP_EXPIRED"],
  ] as const)(
    "a %s code answers %s and writes nothing",
    async (reason, code) => {
      const { service, prisma, codes } = makeDeps();
      codes.check.mockResolvedValue({ ok: false, reason });

      await expect(service.check("user-1", "123456")).rejects.toMatchObject({
        code,
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();
    },
  );

  it("a proof with nothing to unlink keeps every session and the password", async () => {
    const { service, prisma, codes, tokens, auth } = makeDeps();

    await expect(service.check("user-1", "123456")).resolves.toEqual({
      emailVerified: true,
    });
    expect(codes.consume).toHaveBeenCalledWith(
      prisma,
      "user-1",
      "EMAIL_VERIFICATION",
      CODE_HASH,
    );
    expect(prisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: "user-1", emailVerifiedAt: null },
      data: { emailVerifiedAt: expect.any(Date) },
    });
    // Only emailVerifiedAt: the password is never part of the write.
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(tokens.revokeAllSessionsForUser).not.toHaveBeenCalled();
    expect(auth.issueSession).not.toHaveBeenCalled();
  });

  it("a proof that unlinks an identity moves the session version, ends every session and hands back a new one", async () => {
    const { service, prisma, tokens, auth } = makeDeps();
    prisma.authIdentity.deleteMany.mockResolvedValue({ count: 1 });

    await expect(
      service.check("user-1", "123456", { ip: "203.0.113.9" }),
    ).resolves.toEqual({ emailVerified: true, session: PAIR });

    expect(prisma.authIdentity.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", emailVerified: false },
    });
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { sessionVersion: { increment: 1 } },
    });
    expect(tokens.revokeAllSessionsForUser).toHaveBeenCalledWith("user-1");
    expect(auth.issueSession).toHaveBeenCalledWith(
      expect.objectContaining({ id: "user-1" }),
      { ip: "203.0.113.9" },
      false,
    );
    // Revoked first, then the new session: it is not one of those ended.
    expect(
      tokens.revokeAllSessionsForUser.mock.invocationCallOrder[0],
    ).toBeLessThan(auth.issueSession.mock.invocationCallOrder[0]!);
  });

  it("a code used by a parallel check answers success once the account is verified", async () => {
    const { service, prisma, codes } = makeDeps();
    codes.consume.mockResolvedValue(false);
    prisma.user.findUniqueOrThrow
      .mockResolvedValueOnce(makeUser())
      .mockResolvedValueOnce(makeUser({ emailVerifiedAt: new Date() }));

    await expect(service.check("user-1", "123456")).resolves.toEqual({
      emailVerified: true,
    });
    expect(prisma.user.updateMany).not.toHaveBeenCalled();
  });

  it("a code replaced between check and use answers OTP_EXPIRED", async () => {
    const { service, codes } = makeDeps();
    codes.consume.mockResolvedValue(false);

    await expect(service.check("user-1", "123456")).rejects.toMatchObject({
      code: "OTP_EXPIRED",
    });
  });
});
