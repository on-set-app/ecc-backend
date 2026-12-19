import { verifyPassword } from "../../../common/crypto/password";

import { provisionAdmin, type ProvisioningPrisma } from "./admin-provisioning";

function makePrisma(existing: Record<string, unknown> | null = null) {
  return {
    user: {
      findUnique: jest.fn().mockResolvedValue(existing),
      create: jest
        .fn()
        .mockImplementation(({ data }) =>
          Promise.resolve({ id: "new-1", ...data }),
        ),
      update: jest
        .fn()
        .mockImplementation(({ data }) =>
          Promise.resolve({ id: "adm-1", email: "ops@onset.test", ...data }),
        ),
    },
    refreshToken: {
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
  };
}

const COST = { cost: 2 ** 10 };

describe("provisionAdmin", () => {
  it("creates a confirmed ADMIN with a hashed password and returns the plaintext once", async () => {
    const prisma = makePrisma();

    const result = await provisionAdmin(
      prisma as unknown as ProvisioningPrisma,
      {
        email: " Ops@Onset.test ",
        fullName: "Ops Lead",
        hashOptions: COST,
      },
    );

    expect(result.created).toBe(true);
    expect(result.email).toBe("ops@onset.test");
    expect(result.password).toHaveLength(24);
    const data = prisma.user.create.mock.calls[0][0].data;
    expect(data.role).toBe("ADMIN");
    expect(data.roleConfirmedAt).toBeInstanceOf(Date);
    expect(data.email).toBe("ops@onset.test");
    expect(data.fullName).toBe("Ops Lead");
    await expect(
      verifyPassword(result.password, data.passwordHash),
    ).resolves.toBe(true);
  });

  it("uses a caller-supplied password when given", async () => {
    const prisma = makePrisma();

    const result = await provisionAdmin(
      prisma as unknown as ProvisioningPrisma,
      {
        email: "ops@onset.test",
        fullName: "Ops Lead",
        password: "chosen-by-human-1234",
        hashOptions: COST,
      },
    );

    expect(result.password).toBe("chosen-by-human-1234");
  });

  it("refuses a password shorter than 12 characters", async () => {
    const prisma = makePrisma();

    await expect(
      provisionAdmin(prisma as unknown as ProvisioningPrisma, {
        email: "ops@onset.test",
        fullName: "Ops Lead",
        password: "short",
        hashOptions: COST,
      }),
    ).rejects.toThrow(/12 characters/);
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it("refuses to touch an existing non-admin account", async () => {
    const prisma = makePrisma({
      id: "u1",
      email: "ops@onset.test",
      role: "PRODUCER",
    });

    await expect(
      provisionAdmin(prisma as unknown as ProvisioningPrisma, {
        email: "ops@onset.test",
        fullName: "x",
        hashOptions: COST,
      }),
    ).rejects.toThrow(/PRODUCER/);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("refuses to overwrite an existing admin unless resetPassword is set", async () => {
    const prisma = makePrisma({
      id: "adm-1",
      email: "ops@onset.test",
      role: "ADMIN",
    });

    await expect(
      provisionAdmin(prisma as unknown as ProvisioningPrisma, {
        email: "ops@onset.test",
        fullName: "x",
        hashOptions: COST,
      }),
    ).rejects.toThrow(/--reset-password/);
  });

  it("rotates the password of an existing admin with resetPassword", async () => {
    const prisma = makePrisma({
      id: "adm-1",
      email: "ops@onset.test",
      role: "ADMIN",
    });

    const result = await provisionAdmin(
      prisma as unknown as ProvisioningPrisma,
      {
        email: "ops@onset.test",
        fullName: "x",
        resetPassword: true,
        hashOptions: COST,
      },
    );

    expect(result.created).toBe(false);
    const data = prisma.user.update.mock.calls[0][0].data;
    await expect(
      verifyPassword(result.password, data.passwordHash),
    ).resolves.toBe(true);
  });

  it("revokes every live session of the admin when the password is reset", async () => {
    const prisma = makePrisma({
      id: "adm-1",
      email: "ops@onset.test",
      role: "ADMIN",
    });

    await provisionAdmin(prisma as unknown as ProvisioningPrisma, {
      email: "ops@onset.test",
      fullName: "x",
      resetPassword: true,
      hashOptions: COST,
    });

    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: "adm-1", revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
  });

  it("does not touch sessions when creating a brand-new admin", async () => {
    const prisma = makePrisma();

    await provisionAdmin(prisma as unknown as ProvisioningPrisma, {
      email: "ops@onset.test",
      fullName: "x",
      hashOptions: COST,
    });

    expect(prisma.refreshToken.updateMany).not.toHaveBeenCalled();
  });

  it("rejects an invalid email", async () => {
    const prisma = makePrisma();

    await expect(
      provisionAdmin(prisma as unknown as ProvisioningPrisma, {
        email: "not-an-email",
        fullName: "x",
        hashOptions: COST,
      }),
    ).rejects.toThrow(/email/i);
  });
});
