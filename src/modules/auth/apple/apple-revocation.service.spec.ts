import type { PrismaService } from "../../../infra/prisma/prisma.service";

import { AppleRevocationService } from "./apple-revocation.service";
import type { AppleTokenClient } from "./apple-token-client";

function makeDeps(configured = true) {
  const prisma = {
    authIdentity: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      update: jest.fn().mockResolvedValue({}),
      findMany: jest.fn().mockResolvedValue([]),
    },
  };
  const apple = {
    configured,
    exchangeCode: jest.fn().mockResolvedValue("rt-1"),
    revokeRefreshToken: jest.fn().mockResolvedValue(true),
  };
  const service = new AppleRevocationService(
    prisma as unknown as PrismaService,
    apple as unknown as AppleTokenClient,
  );
  return { service, prisma, apple };
}

describe("AppleRevocationService.rememberFromCode", () => {
  it("keeps the refresh token and client id on that Apple identity", async () => {
    const { service, prisma, apple } = makeDeps();
    await service.rememberFromCode("apple-sub", "app.on-set", "code-1");
    expect(apple.exchangeCode).toHaveBeenCalledWith("code-1", "app.on-set");
    expect(prisma.authIdentity.updateMany).toHaveBeenCalledWith({
      where: { provider: "APPLE", subject: "apple-sub" },
      data: { appleRefreshToken: "rt-1", appleClientId: "app.on-set" },
    });
  });

  it("does nothing without the key, a code or a client id", async () => {
    for (const [configured, clientId, code] of [
      [false, "app.on-set", "code"],
      [true, null, "code"],
      [true, "app.on-set", undefined],
      [true, "app.on-set", null],
    ] as const) {
      const { service, prisma, apple } = makeDeps(configured);
      await service.rememberFromCode("apple-sub", clientId, code);
      expect(apple.exchangeCode).not.toHaveBeenCalled();
      expect(prisma.authIdentity.updateMany).not.toHaveBeenCalled();
    }
  });

  it("writes nothing when Apple gives no token, and never throws", async () => {
    const none = makeDeps();
    none.apple.exchangeCode.mockResolvedValueOnce(null);
    await none.service.rememberFromCode("s", "app.on-set", "code");
    expect(none.prisma.authIdentity.updateMany).not.toHaveBeenCalled();

    const broken = makeDeps();
    broken.prisma.authIdentity.updateMany.mockRejectedValueOnce(
      new Error("db"),
    );
    await expect(
      broken.service.rememberFromCode("s", "app.on-set", "code"),
    ).resolves.toBeUndefined();
  });
});

describe("AppleRevocationService.revokeForUser", () => {
  const kept = [
    { id: "i1", appleRefreshToken: "rt-1", appleClientId: "app.on-set" },
    { id: "i2", appleRefreshToken: "rt-2", appleClientId: "app.on-set.dev" },
  ];

  it("revokes each kept token and forgets only the ones Apple accepted", async () => {
    const { service, prisma, apple } = makeDeps();
    prisma.authIdentity.findMany.mockResolvedValueOnce(kept);
    apple.revokeRefreshToken
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    await service.revokeForUser("u1");
    expect(prisma.authIdentity.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: "u1", provider: "APPLE" }),
      }),
    );
    expect(apple.revokeRefreshToken.mock.calls).toEqual([
      ["rt-1", "app.on-set"],
      ["rt-2", "app.on-set.dev"],
    ]);
    expect(prisma.authIdentity.update).toHaveBeenCalledTimes(1);
    expect(prisma.authIdentity.update).toHaveBeenCalledWith({
      where: { id: "i1" },
      data: { appleRefreshToken: null, appleClientId: null },
    });
  });

  it("does nothing without the key, and never throws", async () => {
    const off = makeDeps(false);
    await off.service.revokeForUser("u1");
    expect(off.prisma.authIdentity.findMany).not.toHaveBeenCalled();

    const broken = makeDeps();
    broken.prisma.authIdentity.findMany.mockRejectedValueOnce(new Error("db"));
    await expect(broken.service.revokeForUser("u1")).resolves.toBeUndefined();
  });
});
