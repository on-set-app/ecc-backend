import type { User } from "@prisma/client";

import type { PrismaService } from "../../../infra/prisma/prisma.service";
import type { AuthService } from "../auth.service";
import type { TokenService } from "../tokens/token.service";

import { SocialAuthService } from "./social-auth.service";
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
    authIdentity: { create: jest.fn().mockResolvedValue({}) },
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
  };
  const tokens = { revokeAllSessionsForUser: jest.fn() };
  const verifier = {
    verifyApple: jest.fn().mockResolvedValue(verified),
    verifyGoogle: jest.fn().mockResolvedValue(verified),
  };
  const service = new SocialAuthService(
    prisma as unknown as PrismaService,
    auth as unknown as AuthService,
    tokens as unknown as TokenService,
    verifier as unknown as SocialTokenVerifier,
  );
  return { service, prisma, tx, auth, tokens };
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
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: {},
    });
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
    expect(auth.issueSession).toHaveBeenCalledWith(user, {}, false);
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

  it("an unproven account linked by a verified email loses its password and sessions (takeover guard)", async () => {
    const { service, prisma, tx, tokens } = makeDeps(identity());
    prisma.user.findUnique.mockResolvedValue(
      makeUser({ emailVerifiedAt: null, passwordHash: "scrypt$x" }),
    );

    await service.google({ idToken: "t", intent: "signin" });

    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { emailVerifiedAt: expect.any(Date), passwordHash: null },
    });
    expect(tokens.revokeAllSessionsForUser).toHaveBeenCalledWith("user-1");
  });

  it("never links on an email the provider does not vouch for", async () => {
    const { service, prisma, tx } = makeDeps(
      identity({ emailVerified: false }),
    );
    prisma.user.findUnique.mockResolvedValue(makeUser());

    await expect(
      service.google({ idToken: "t", intent: "signin" }),
    ).rejects.toMatchObject({ code: "ACCOUNT_NOT_FOUND", status: 404 });
    await expect(
      service.google({
        idToken: "t",
        intent: "signup",
        role: "TALENT",
        consent: CONSENT,
      }),
    ).rejects.toMatchObject({ code: "EMAIL_IN_USE", status: 409 });
    expect(tx.authIdentity.create).not.toHaveBeenCalled();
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
