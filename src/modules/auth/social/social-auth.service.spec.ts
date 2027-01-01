import type { User } from "@prisma/client";

import type { PrismaService } from "../../../infra/prisma/prisma.service";
import type { AuthService } from "../auth.service";
import type { TokenService } from "../tokens/token.service";

import type { AppleRevocationService } from "../apple/apple-revocation.service";
import { SocialAuthService, appleFullName } from "./social-auth.service";
import type {
  SocialTokenVerifier,
  VerifiedIdentity,
} from "./social-token-verifier";

const CONSENT = {
  termsVersion: "t",
  privacyVersion: "p",
  locale: "en" as const,
};
const PAIR = { accessToken: "a", refreshToken: "r" };

function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: "user-1",
    email: "mona@example.com",
    role: "TALENT",
    accountType: "ADULT_TALENT",
    fullName: "Mona Zaki",
    emailVerifiedAt: new Date("2026-11-01T00:00:00Z"),
    passwordHash: null,
    deletedAt: null,
    ...overrides,
  } as User;
}

function identity(overrides: Partial<VerifiedIdentity> = {}): VerifiedIdentity {
  return {
    provider: "GOOGLE",
    subject: "g-1",
    email: "mona@example.com",
    emailVerified: true,
    isPrivateRelay: false,
    ...overrides,
  };
}

function makeDeps(verified: VerifiedIdentity) {
  const tx = {
    authIdentity: {
      create: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    user: {
      update: jest.fn(async ({ data }: { data: Partial<User> }) =>
        makeUser(data),
      ),
    },
  };
  const prisma = {
    authIdentity: {
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
    },
    user: {
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn(async ({ data }: { data: Partial<User> }) =>
        makeUser(data),
      ),
    },
    $transaction: jest.fn(async (cb: (t: typeof tx) => unknown) => cb(tx)),
    authRateLimit: {},
  };
  const auth = {
    issueSession: jest.fn().mockResolvedValue(PAIR),
    createAccount: jest.fn(async () => makeUser()),
    // Update 5: past the restore week by default (ACCOUNT_LOCKED).
    restoreOrLock: jest.fn(async (_user: unknown, locked: () => Error) => {
      throw locked();
    }),
  };
  const tokens = { revokeAllSessionsForUser: jest.fn() };
  const verifier = {
    verifyApple: jest.fn().mockResolvedValue(verified),
    verifyGoogle: jest.fn().mockResolvedValue(verified),
  };
  const appleTokens = { rememberFromCode: jest.fn() };
  const service = new SocialAuthService(
    prisma as unknown as PrismaService,
    auth as unknown as AuthService,
    tokens as unknown as TokenService,
    verifier as unknown as SocialTokenVerifier,
    appleTokens as unknown as AppleRevocationService,
  );
  return { service, prisma, tx, auth, tokens, appleTokens, verifier };
}

describe("SocialAuthService — linking never changes the account", () => {
  it("a named talent signing up through Google as PRODUCER stays a TALENT with the same name", async () => {
    const { service, prisma, tx, auth } = makeDeps(identity());
    prisma.user.findUnique.mockResolvedValue(makeUser());

    await service.google({
      idToken: "t",
      intent: "signup",
      role: "PRODUCER",
      referralCode: "ABC123",
      consent: CONSENT,
    });

    expect(auth.createAccount).not.toHaveBeenCalled();
    expect(tx.authIdentity.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ userId: "user-1", provider: "GOOGLE" }),
    });
    // Nothing on the user changes: no role, accountType, referral or name.
    expect(tx.user.update).not.toHaveBeenCalled();
    const issued = auth.issueSession.mock.calls[0][0] as User;
    expect(issued.role).toBe("TALENT");
    expect(issued.fullName).toBe("Mona Zaki");
    expect(auth.issueSession.mock.calls[0][2]).toBe(false);
  });

  it("an existing linked identity signs in without touching role or name", async () => {
    const user = makeUser({ fullName: "Mona Zaki" });
    const { service, prisma, auth } = makeDeps(
      identity({ provider: "APPLE", subject: "001.a" }),
    );
    prisma.authIdentity.findUnique.mockResolvedValue({ id: "ai-1", user });

    await service.apple({
      identityToken: "t",
      rawNonce: "n",
      fullName: { givenName: "Someone", familyName: "Else" },
      intent: "signup",
      role: "PRODUCER",
      consent: CONSENT,
    });

    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(auth.issueSession).toHaveBeenCalledWith(user, {}, false, {
      accountRestored: false,
    });
  });

  it("Apple's first-time name fills a null fullName, and only that", async () => {
    const user = makeUser({ fullName: null });
    const { service, prisma } = makeDeps(
      identity({ provider: "APPLE", subject: "001.a" }),
    );
    prisma.authIdentity.findUnique.mockResolvedValue({ id: "ai-1", user });

    await service.apple({
      identityToken: "t",
      rawNonce: "n",
      fullName: { givenName: "Mona", familyName: "Zaki" },
      intent: "signin",
    });

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { fullName: "Mona Zaki" },
    });
  });

  it("Apple's first-time name sent as one string (app build 21) fills a null fullName too", async () => {
    const user = makeUser({ fullName: null });
    const { service, prisma } = makeDeps(
      identity({ provider: "APPLE", subject: "001.a" }),
    );
    prisma.authIdentity.findUnique.mockResolvedValue({ id: "ai-1", user });

    await service.apple({
      identityToken: "t",
      rawNonce: "n",
      fullName: "  Mona   Zaki ",
      intent: "signin",
    });

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { fullName: "Mona Zaki" },
    });
  });

  it("an unproven account linked by a verified email loses its password and sessions (takeover guard)", async () => {
    const { service, prisma, tx, tokens } = makeDeps(identity());
    prisma.user.findUnique.mockResolvedValue(
      makeUser({ emailVerifiedAt: null, passwordHash: "scrypt$x" }),
    );

    await service.google({ idToken: "t", intent: "signin" });

    // Review 1: unverified identities go and the session version moves in
    // the same write, before the new identity is linked.
    expect(tx.authIdentity.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", emailVerified: false },
    });
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: {
        emailVerifiedAt: expect.any(Date),
        passwordHash: null,
        sessionVersion: { increment: 1 },
      },
    });
    expect(tx.authIdentity.deleteMany.mock.invocationCallOrder[0]).toBeLessThan(
      tx.authIdentity.create.mock.invocationCallOrder[0],
    );
    expect(tx.authIdentity.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ emailVerified: true }),
    });
    expect(tokens.revokeAllSessionsForUser).toHaveBeenCalledWith("user-1");
  });

  it("review 1: never links or creates on an email the provider does not vouch for (409 SOCIAL_EMAIL_UNVERIFIED)", async () => {
    const { service, prisma, tx, auth } = makeDeps(
      identity({ emailVerified: false }),
    );
    prisma.user.findUnique.mockResolvedValue(makeUser());

    for (const intent of ["signin", "signup"] as const) {
      await expect(
        service.google({
          idToken: "t",
          intent,
          role: "TALENT",
          consent: CONSENT,
        }),
      ).rejects.toMatchObject({ code: "SOCIAL_EMAIL_UNVERIFIED", status: 409 });
    }
    // Not even looked up: the answer says nothing about the address.
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(tx.authIdentity.create).not.toHaveBeenCalled();
    expect(auth.createAccount).not.toHaveBeenCalled();
  });

  it("review 1: a token with no email creates nothing (409 SOCIAL_EMAIL_UNVERIFIED)", async () => {
    const { service, auth } = makeDeps(
      identity({ email: null, emailVerified: false }),
    );
    await expect(
      service.google({
        idToken: "t",
        intent: "signup",
        role: "TALENT",
        consent: CONSENT,
      }),
    ).rejects.toMatchObject({ code: "SOCIAL_EMAIL_UNVERIFIED", status: 409 });
    expect(auth.createAccount).not.toHaveBeenCalled();
  });

  it("creates a new account proven, from a vouched-for email only", async () => {
    const { service, auth } = makeDeps(identity());
    await service.google({
      idToken: "t",
      intent: "signup",
      role: "TALENT",
      consent: CONSENT,
    });
    expect(auth.createAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        emailVerified: true,
        identity: expect.objectContaining({ emailVerified: true }),
      }),
      {},
    );
  });

  it("a linked identity still signs in, and its vouched-for flag is never downgraded", async () => {
    const user = makeUser();
    const { service, prisma, auth } = makeDeps(
      identity({ emailVerified: false }),
    );
    prisma.authIdentity.findUnique.mockResolvedValue({
      id: "ai-1",
      emailVerified: true,
      user,
    });

    await service.google({ idToken: "t", intent: "signin" });

    expect(prisma.authIdentity.update).toHaveBeenCalledWith({
      where: { id: "ai-1" },
      data: expect.objectContaining({ emailVerified: true }),
    });
    expect(auth.issueSession).toHaveBeenCalledWith(user, {}, false, {
      accountRestored: false,
    });
  });

  it("never finds or links an admin", async () => {
    const { service, prisma, tx } = makeDeps(identity());
    prisma.user.findUnique.mockResolvedValue(makeUser({ role: "ADMIN" }));

    await expect(
      service.google({ idToken: "t", intent: "signin" }),
    ).rejects.toMatchObject({ code: "ACCOUNT_NOT_FOUND" });
    expect(tx.authIdentity.create).not.toHaveBeenCalled();
  });
});

describe("appleFullName: Apple's parts or the app's joined string", () => {
  it.each([
    [{ givenName: "Mona", familyName: "Zaki" }, "Mona Zaki"],
    [{ givenName: " Mona ", familyName: null }, "Mona"],
    ["Mona Zaki", "Mona Zaki"],
    ["  Mona \t  Nour   Zaki ", "Mona Nour Zaki"],
  ])("%j → %j", (input, expected) => {
    expect(appleFullName(input)).toBe(expected);
  });

  it.each([
    [null],
    [undefined],
    [""],
    ["   "],
    ["M"],
    [{ givenName: null, familyName: null }],
    ["x".repeat(121)],
  ])("%j → null (dropped, never refused)", (input) => {
    expect(appleFullName(input)).toBeNull();
  });
});

describe("SocialAuthService — Sign in with Apple disconnect", () => {
  it("after an Apple sign-in, hands the code and the token's client id on to be kept", async () => {
    const user = makeUser();
    const { service, prisma, appleTokens, auth } = makeDeps(
      identity({ provider: "APPLE", subject: "001.a", audience: "app.on-set" }),
    );
    prisma.authIdentity.findUnique.mockResolvedValue({ id: "ai-1", user });

    await service.apple({
      identityToken: "t",
      rawNonce: "n",
      authorizationCode: "code-1",
      intent: "signin",
    });

    expect(appleTokens.rememberFromCode).toHaveBeenCalledWith(
      "001.a",
      "app.on-set",
      "code-1",
    );
    expect(
      appleTokens.rememberFromCode.mock.invocationCallOrder[0],
    ).toBeGreaterThan(auth.issueSession.mock.invocationCallOrder[0]);
  });

  it("passes no code when the app sends none, and Google never calls it", async () => {
    const user = makeUser();
    const apple = makeDeps(identity({ provider: "APPLE", subject: "001.a" }));
    apple.prisma.authIdentity.findUnique.mockResolvedValue({
      id: "ai-1",
      user,
    });
    await apple.service.apple({
      identityToken: "t",
      rawNonce: "n",
      intent: "signin",
    });
    expect(apple.appleTokens.rememberFromCode).toHaveBeenCalledWith(
      "001.a",
      undefined,
      undefined,
    );

    const google = makeDeps(identity());
    google.prisma.authIdentity.findUnique.mockResolvedValue({
      id: "ai-2",
      user,
    });
    await google.service.google({
      idToken: "t",
      rawNonce: "n",
      intent: "signin",
    });
    expect(google.appleTokens.rememberFromCode).not.toHaveBeenCalled();
  });
});
