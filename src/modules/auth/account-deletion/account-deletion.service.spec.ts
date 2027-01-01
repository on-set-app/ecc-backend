import {
  AccountSuspendedError,
  AuthProviderUnavailableError,
  OtpResendCooldownError,
  ReauthFailedError,
  ReauthMethodUnavailableError,
  SocialTokenInvalidError,
} from "../../../common/errors/domain-errors";
import { NotFoundError } from "../../../common/errors/app-error";
import type { PrismaService } from "../../../infra/prisma/prisma.service";
import type { UsersService } from "../../users/users.service";
import type { AccountCodeService } from "../account-code/account-code.service";
import { consumeAuthRateLimit, refundAuthRateLimit } from "../auth-rate-limit";
import type { PasswordHasher } from "../password/password-hasher";
import type { SocialTokenVerifier } from "../social/social-token-verifier";
import {
  AccountDeletionService,
  deletionMethods,
} from "./account-deletion.service";

jest.mock("../auth-rate-limit", () => ({
  consumeAuthRateLimit: jest.fn().mockResolvedValue(undefined),
  refundAuthRateLimit: jest.fn().mockResolvedValue(undefined),
}));

const consume = consumeAuthRateLimit as jest.Mock;
const refund = refundAuthRateLimit as jest.Mock;
const DELETED_AT = new Date("2027-01-01T10:00:00.000Z");

function account(over: Record<string, unknown> = {}) {
  return {
    id: "u1",
    email: "owner@example.com",
    locale: "en",
    passwordHash: "hash",
    deletedAt: null,
    suspendedAt: null,
    authIdentities: [] as Array<{ provider: string; subject: string }>,
    ...over,
  };
}

function build(user = account()) {
  const prisma = {
    user: { findUnique: jest.fn().mockResolvedValue(user) },
  };
  const users = {
    assertMayDelete: jest.fn((u: { suspendedAt: Date | null }) => {
      if (u.suspendedAt) {
        throw new AccountSuspendedError("Account suspended", "Suspended");
      }
    }),
    softDeleteAccount: jest.fn(
      async (
        _id: string,
        opts: { inTx?: (tx: unknown) => Promise<void> } = {},
      ) => {
        await opts.inTx?.({ tx: true });
        return { deletedAt: DELETED_AT };
      },
    ),
  };
  const hasher = { verifyOrDummy: jest.fn().mockResolvedValue(true) };
  const verifier = {
    verifyApple: jest.fn(),
    verifyGoogle: jest.fn(),
  };
  const codes = {
    cooldownLeft: jest.fn().mockResolvedValue(0),
    send: jest.fn().mockResolvedValue({ sent: true }),
    check: jest.fn().mockResolvedValue({ ok: true, codeHash: "h1" }),
    consume: jest.fn().mockResolvedValue(true),
  };
  const service = new AccountDeletionService(
    prisma as unknown as PrismaService,
    users as unknown as UsersService,
    hasher as unknown as PasswordHasher,
    verifier as unknown as SocialTokenVerifier,
    codes as unknown as AccountCodeService,
  );
  return { service, prisma, users, hasher, verifier, codes };
}

describe("deletionMethods", () => {
  it("lists password, then each linked provider; a code only when there is nothing else", () => {
    expect(deletionMethods(account())).toEqual(["PASSWORD"]);
    expect(
      deletionMethods(
        account({
          authIdentities: [
            { provider: "GOOGLE", subject: "g" },
            { provider: "APPLE", subject: "a" },
          ],
        }),
      ),
    ).toEqual(["PASSWORD", "APPLE", "GOOGLE"]);
    expect(
      deletionMethods(
        account({
          passwordHash: null,
          authIdentities: [{ provider: "APPLE", subject: "a" }],
        }),
      ),
    ).toEqual(["APPLE"]);
    expect(deletionMethods(account({ passwordHash: null }))).toEqual([
      "EMAIL_CODE",
    ]);
    // No password, no identity, no address: nothing to confirm with.
    expect(
      deletionMethods(account({ passwordHash: null, email: null })),
    ).toEqual([]);
  });
});

describe("AccountDeletionService", () => {
  beforeEach(() => {
    consume.mockClear().mockResolvedValue(undefined);
    refund.mockClear();
  });

  it("a deleted or missing account is not found", async () => {
    const { service, prisma } = build();
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(service.methods("u1")).rejects.toBeInstanceOf(NotFoundError);
    prisma.user.findUnique.mockResolvedValue(
      account({ deletedAt: new Date() }),
    );
    await expect(service.methods("u1")).rejects.toBeInstanceOf(NotFoundError);
  });

  describe("confirm", () => {
    it("PASSWORD: the right one deletes and gives back the slot; the result names the 30-day window and the day-7 release", async () => {
      const { service, users, hasher } = build();
      const res = await service.confirm("u1", {
        method: "PASSWORD",
        password: "secret",
      });
      expect(hasher.verifyOrDummy).toHaveBeenCalledWith("secret", "hash");
      expect(users.softDeleteAccount).toHaveBeenCalledWith("u1", {
        inTx: undefined,
      });
      expect(res).toEqual({
        deletedAt: "2027-01-01T10:00:00.000Z",
        restorableUntil: "2027-01-31T10:00:00.000Z",
        releaseAt: "2027-01-08T10:00:00.000Z",
      });
      expect(consume).toHaveBeenCalledWith(
        expect.anything(),
        "account-delete-reauth:user:u1",
        expect.any(Number),
        expect.any(Date),
        expect.any(String),
      );
      expect(refund).toHaveBeenCalledTimes(1);
    });

    it("PASSWORD: a wrong one is REAUTH_FAILED, keeps the slot and deletes nothing", async () => {
      const { service, users, hasher } = build();
      hasher.verifyOrDummy.mockResolvedValue(false);
      await expect(
        service.confirm("u1", { method: "PASSWORD", password: "nope" }),
      ).rejects.toBeInstanceOf(ReauthFailedError);
      expect(refund).not.toHaveBeenCalled();
      expect(users.softDeleteAccount).not.toHaveBeenCalled();
    });

    it("past the failure budget the proof is not even checked", async () => {
      const { service, hasher } = build();
      consume.mockRejectedValue(
        new OtpResendCooldownError("Too many", "Too many"),
      );
      await expect(
        service.confirm("u1", { method: "PASSWORD", password: "secret" }),
      ).rejects.toBeInstanceOf(OtpResendCooldownError);
      expect(hasher.verifyOrDummy).not.toHaveBeenCalled();
    });

    it("a method the account lacks is REAUTH_METHOD_UNAVAILABLE with the ones it has, before any budget", async () => {
      const { service } = build();
      const err = await service
        .confirm("u1", { method: "EMAIL_CODE", code: "123456" })
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ReauthMethodUnavailableError);
      expect((err as ReauthMethodUnavailableError).params).toEqual({
        methods: ["PASSWORD"],
      });
      expect(consume).not.toHaveBeenCalled();
    });

    it("a suspended account is refused before any proof", async () => {
      const { service, hasher } = build(account({ suspendedAt: new Date() }));
      await expect(
        service.confirm("u1", { method: "PASSWORD", password: "secret" }),
      ).rejects.toBeInstanceOf(AccountSuspendedError);
      expect(hasher.verifyOrDummy).not.toHaveBeenCalled();
    });

    it("APPLE: the account's own identity confirms; someone else's valid token does not", async () => {
      const user = account({
        passwordHash: null,
        authIdentities: [{ provider: "APPLE", subject: "mine" }],
      });
      const { service, verifier, users } = build(user);
      verifier.verifyApple.mockResolvedValue({
        provider: "APPLE",
        subject: "someone-else",
      });
      await expect(
        service.confirm("u1", {
          method: "APPLE",
          identityToken: "t",
          rawNonce: "n",
        }),
      ).rejects.toBeInstanceOf(ReauthFailedError);
      expect(users.softDeleteAccount).not.toHaveBeenCalled();

      verifier.verifyApple.mockResolvedValue({
        provider: "APPLE",
        subject: "mine",
      });
      await service.confirm("u1", {
        method: "APPLE",
        identityToken: "t",
        rawNonce: "n",
      });
      expect(verifier.verifyApple).toHaveBeenLastCalledWith("t", "n");
      expect(users.softDeleteAccount).toHaveBeenCalledTimes(1);
    });

    it("GOOGLE: an invalid token is a wrong proof; a provider outage is not a failure", async () => {
      const user = account({
        authIdentities: [{ provider: "GOOGLE", subject: "g1" }],
      });
      const { service, verifier } = build(user);
      verifier.verifyGoogle.mockRejectedValue(
        new SocialTokenInvalidError("Invalid", "Invalid"),
      );
      await expect(
        service.confirm("u1", { method: "GOOGLE", idToken: "t" }),
      ).rejects.toBeInstanceOf(ReauthFailedError);
      expect(refund).not.toHaveBeenCalled();

      verifier.verifyGoogle.mockRejectedValue(
        new AuthProviderUnavailableError("Down", "Down"),
      );
      await expect(
        service.confirm("u1", { method: "GOOGLE", idToken: "t" }),
      ).rejects.toBeInstanceOf(AuthProviderUnavailableError);
      expect(refund).toHaveBeenCalledTimes(1);
    });

    it("EMAIL_CODE: the code is checked, then used up inside the lock", async () => {
      const { service, codes, users } = build(account({ passwordHash: null }));
      await service.confirm("u1", { method: "EMAIL_CODE", code: "123456" });
      expect(codes.check).toHaveBeenCalledWith(
        { userId: "u1", address: "owner@example.com" },
        "ACCOUNT_DELETION",
        "123456",
      );
      expect(codes.consume).toHaveBeenCalledWith(
        { tx: true },
        "u1",
        "ACCOUNT_DELETION",
        "h1",
      );
      expect(users.softDeleteAccount).toHaveBeenCalledTimes(1);
    });

    it("EMAIL_CODE: a wrong or expired code is REAUTH_FAILED (with the reason when it helps)", async () => {
      const { service, codes } = build(account({ passwordHash: null }));
      codes.check.mockResolvedValue({ ok: false, reason: "INVALID" });
      const wrong = await service
        .confirm("u1", { method: "EMAIL_CODE", code: "000000" })
        .catch((e: unknown) => e);
      expect(wrong).toBeInstanceOf(ReauthFailedError);
      expect((wrong as ReauthFailedError).params).toEqual({});

      codes.check.mockResolvedValue({ ok: false, reason: "EXPIRED" });
      const expired = await service
        .confirm("u1", { method: "EMAIL_CODE", code: "000000" })
        .catch((e: unknown) => e);
      expect((expired as ReauthFailedError).params).toEqual({
        reason: "EXPIRED",
      });
    });

    it("EMAIL_CODE: a code already used by a racing request fails the deletion", async () => {
      const { service, codes } = build(account({ passwordHash: null }));
      codes.consume.mockResolvedValue(false);
      await expect(
        service.confirm("u1", { method: "EMAIL_CODE", code: "123456" }),
      ).rejects.toBeInstanceOf(ReauthFailedError);
    });
  });

  describe("sendCode", () => {
    it("is only for code-only accounts", async () => {
      const { service, codes } = build();
      await expect(service.sendCode("u1")).rejects.toBeInstanceOf(
        ReauthMethodUnavailableError,
      );
      expect(codes.send).not.toHaveBeenCalled();
    });

    it("sends an ACCOUNT_DELETION code within the limits", async () => {
      const { service, codes } = build(account({ passwordHash: null }));
      await service.sendCode("u1", { ip: "203.0.113.9" });
      expect(consume).toHaveBeenCalledTimes(2);
      expect(codes.send).toHaveBeenCalledWith(
        { id: "u1", email: "owner@example.com", locale: "en" },
        "ACCOUNT_DELETION",
      );
    });

    it("inside the cooldown it spends no budget", async () => {
      const { service, codes } = build(account({ passwordHash: null }));
      codes.cooldownLeft.mockResolvedValue(30);
      await expect(service.sendCode("u1")).rejects.toBeInstanceOf(
        OtpResendCooldownError,
      );
      expect(consume).not.toHaveBeenCalled();
      expect(codes.send).not.toHaveBeenCalled();
    });
  });
});
