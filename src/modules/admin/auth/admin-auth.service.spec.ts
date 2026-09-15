import { RefreshTokenInvalidError } from "../../../common/errors/domain-errors";
import {
  AdminInvalidCredentialsError,
  AdminLoginLockedError,
} from "../../../common/errors/domain-errors";
import type { AuditService } from "../../../infra/audit/audit.service";
import type { PrismaService } from "../../../infra/prisma/prisma.service";
import type { RedisService } from "../../../infra/redis/redis.service";
import type { TokenService } from "../../auth/tokens/token.service";

import { AdminAuthService } from "./admin-auth.service";
import { hashPassword } from "./password";

const PAIR = {
  accessToken: "a",
  refreshToken: "r",
  expiresIn: 600,
  refreshJti: "j",
};
const CTX = { ip: "41.35.0.1", userAgent: "AdminWeb/1.0" };

async function makeAdminRow(password = "hunter2-hunter2") {
  return {
    id: "adm-1",
    email: "ops@onset.test",
    phone: null,
    role: "ADMIN",
    roleConfirmedAt: new Date("2026-08-01T00:00:00Z"),
    fullName: "Ops Lead",
    locale: "en",
    deletedAt: null,
    passwordHash: await hashPassword(password, { cost: 2 ** 10 }),
  };
}

function makeDeps() {
  const prisma = {
    user: {
      findUnique: jest.fn(),
    },
  };
  const tokens = {
    issuePair: jest.fn().mockResolvedValue(PAIR),
    rotate: jest.fn(),
    revokeByRefreshToken: jest.fn(),
  };
  const audit = { log: jest.fn().mockResolvedValue(undefined) };
  const redisClient = {
    get: jest.fn().mockResolvedValue(null),
    incr: jest.fn().mockResolvedValue(1),
    expire: jest.fn().mockResolvedValue(1),
    del: jest.fn().mockResolvedValue(1),
    ttl: jest.fn().mockResolvedValue(900),
  };
  const redis = { getClient: () => redisClient };
  const service = new AdminAuthService(
    prisma as unknown as PrismaService,
    tokens as unknown as TokenService,
    audit as unknown as AuditService,
    redis as unknown as RedisService,
  );
  return { prisma, tokens, audit, redisClient, service };
}

describe("AdminAuthService.login", () => {
  it("issues an ADMIN token pair for a correct email + password and audits the login", async () => {
    const { prisma, tokens, audit, service } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(await makeAdminRow());

    const pair = await service.login(
      { email: "ops@onset.test", password: "hunter2-hunter2" },
      CTX,
    );

    expect(tokens.issuePair).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "adm-1", role: "ADMIN", ip: CTX.ip }),
    );
    expect(pair.user).toEqual({
      id: "adm-1",
      role: "ADMIN",
      roleConfirmed: true,
      locale: "en",
    });
    expect(audit.log).toHaveBeenCalledWith(
      "adm-1",
      "admin.login",
      "user",
      "adm-1",
      undefined,
      CTX,
    );
  });

  it("normalizes the email (case + whitespace) before lookup", async () => {
    const { prisma, service } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(await makeAdminRow());

    await service.login(
      { email: "  Ops@ONSET.test ", password: "hunter2-hunter2" },
      CTX,
    );

    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { email: "ops@onset.test" },
    });
  });

  it("rejects a wrong password with the generic credentials error and audits the failure", async () => {
    const { prisma, tokens, audit, service } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(await makeAdminRow());

    await expect(
      service.login(
        { email: "ops@onset.test", password: "nope-nope-nope" },
        CTX,
      ),
    ).rejects.toBeInstanceOf(AdminInvalidCredentialsError);

    expect(tokens.issuePair).not.toHaveBeenCalled();
    expect(audit.log).toHaveBeenCalledWith(
      "adm-1",
      "admin.login_failed",
      "user",
      "adm-1",
      { reason: "bad_password" },
      CTX,
    );
  });

  it("rejects an unknown email with the same generic error (no enumeration)", async () => {
    const { prisma, audit, service } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(null);

    await expect(
      service.login(
        { email: "ghost@onset.test", password: "whatever-whatever" },
        CTX,
      ),
    ).rejects.toBeInstanceOf(AdminInvalidCredentialsError);

    expect(audit.log).toHaveBeenCalledWith(
      null,
      "admin.login_failed",
      "admin_auth",
      "ghost@onset.test",
      { reason: "unknown_email" },
      CTX,
    );
  });

  it("rejects a non-admin account even with a correct password", async () => {
    const { prisma, tokens, service } = makeDeps();
    prisma.user.findUnique.mockResolvedValue({
      ...(await makeAdminRow()),
      role: "PRODUCER",
    });

    await expect(
      service.login(
        { email: "ops@onset.test", password: "hunter2-hunter2" },
        CTX,
      ),
    ).rejects.toBeInstanceOf(AdminInvalidCredentialsError);
    expect(tokens.issuePair).not.toHaveBeenCalled();
  });

  it("rejects a soft-deleted admin", async () => {
    const { prisma, service } = makeDeps();
    prisma.user.findUnique.mockResolvedValue({
      ...(await makeAdminRow()),
      deletedAt: new Date(),
    });

    await expect(
      service.login(
        { email: "ops@onset.test", password: "hunter2-hunter2" },
        CTX,
      ),
    ).rejects.toBeInstanceOf(AdminInvalidCredentialsError);
  });

  it("rejects an admin that has no password set (legacy / OTP-only rows)", async () => {
    const { prisma, service } = makeDeps();
    prisma.user.findUnique.mockResolvedValue({
      ...(await makeAdminRow()),
      passwordHash: null,
    });

    await expect(
      service.login(
        { email: "ops@onset.test", password: "hunter2-hunter2" },
        CTX,
      ),
    ).rejects.toBeInstanceOf(AdminInvalidCredentialsError);
  });
});

describe("AdminAuthService.login per-email lockout", () => {
  it("counts a failed attempt against the email with a 15-minute window", async () => {
    const { prisma, redisClient, service } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(await makeAdminRow());

    await service
      .login({ email: "ops@onset.test", password: "nope-nope-nope" }, CTX)
      .catch(() => {});

    expect(redisClient.incr).toHaveBeenCalledWith(
      "admin:login:fail:ops@onset.test",
    );
    expect(redisClient.expire).toHaveBeenCalledWith(
      "admin:login:fail:ops@onset.test",
      900,
    );
  });

  it("refuses even a correct password once the email is locked, without running the hash", async () => {
    const { prisma, tokens, audit, redisClient, service } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(await makeAdminRow());
    redisClient.get.mockResolvedValue("10");
    redisClient.ttl.mockResolvedValue(600);

    const err = await service
      .login({ email: "ops@onset.test", password: "hunter2-hunter2" }, CTX)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AdminLoginLockedError);
    expect((err as AdminLoginLockedError).params).toEqual({
      retryAfterSeconds: 600,
    });
    expect((err as AdminLoginLockedError).message).toContain("10 minutes");

    expect(tokens.issuePair).not.toHaveBeenCalled();
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(audit.log).toHaveBeenCalledWith(
      null,
      "admin.login_failed",
      "admin_auth",
      "ops@onset.test",
      { reason: "locked" },
      CTX,
    );
  });

  it("clears the counter on a successful login", async () => {
    const { prisma, redisClient, service } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(await makeAdminRow());

    await service.login(
      { email: "ops@onset.test", password: "hunter2-hunter2" },
      CTX,
    );

    expect(redisClient.del).toHaveBeenCalledWith(
      "admin:login:fail:ops@onset.test",
    );
  });
});

describe("AdminAuthService.refresh", () => {
  it("rotates only ADMIN tokens and returns the admin identity", async () => {
    const { prisma, tokens, service } = makeDeps();
    tokens.rotate.mockResolvedValue({
      ...PAIR,
      userId: "adm-1",
      role: "ADMIN",
    });
    prisma.user.findUnique.mockResolvedValue(await makeAdminRow());

    const pair = await service.refresh({ refreshToken: "r" }, CTX);

    expect(tokens.rotate).toHaveBeenCalledWith("r", CTX, {
      allowRoles: ["ADMIN"],
    });
    expect(pair.user.role).toBe("ADMIN");
  });

  it("propagates a rejected rotation", async () => {
    const { tokens, service } = makeDeps();
    tokens.rotate.mockRejectedValue(new RefreshTokenInvalidError("no"));

    await expect(
      service.refresh({ refreshToken: "r" }, CTX),
    ).rejects.toBeInstanceOf(RefreshTokenInvalidError);
  });
});

describe("AdminAuthService.logout", () => {
  it("revokes the family and audits who logged out", async () => {
    const { tokens, audit, service } = makeDeps();
    tokens.revokeByRefreshToken.mockResolvedValue({ userId: "adm-1" });

    await service.logout({ refreshToken: "r" }, CTX);

    expect(tokens.revokeByRefreshToken).toHaveBeenCalledWith("r");
    expect(audit.log).toHaveBeenCalledWith(
      "adm-1",
      "admin.logout",
      "user",
      "adm-1",
      undefined,
      CTX,
    );
  });

  it("is silent and writes no audit for an unrecognized token", async () => {
    const { tokens, audit, service } = makeDeps();
    tokens.revokeByRefreshToken.mockResolvedValue(null);

    await expect(
      service.logout({ refreshToken: "junk" }, CTX),
    ).resolves.toBeUndefined();
    expect(audit.log).not.toHaveBeenCalled();
  });
});

describe("AdminAuthService.me", () => {
  it("returns the admin profile view", async () => {
    const { prisma, service } = makeDeps();
    prisma.user.findUnique.mockResolvedValue(await makeAdminRow());

    await expect(service.me("adm-1")).resolves.toEqual({
      id: "adm-1",
      email: "ops@onset.test",
      fullName: "Ops Lead",
      role: "ADMIN",
      locale: "en",
    });
  });
});
