import { randomBytes } from "node:crypto";

import type { PrismaClient } from "@prisma/client";

import { ADMIN_PASSWORD_MIN_LENGTH, AdminEmail } from "@shared";

import {
  hashPassword,
  type HashPasswordOptions,
} from "../../../common/crypto/password";

export type ProvisioningPrisma = Pick<PrismaClient, "user" | "refreshToken">;

export interface ProvisionAdminInput {
  email: string;
  fullName: string;
  /** Omit to generate a strong random password. */
  password?: string;
  /** Required to change the password of an admin that already exists. */
  resetPassword?: boolean;
  hashOptions?: HashPasswordOptions;
}

export interface ProvisionAdminResult {
  id: string;
  email: string;
  /** Plaintext, returned exactly once for the operator to hand over. */
  password: string;
  created: boolean;
}

const GENERATED_PASSWORD_BYTES = 18; // → 24 base64url chars

/**
 * The only way an ADMIN account comes into existence. Deliberately not an
 * HTTP endpoint: it is run by an operator with database access, via
 * `pnpm admin:create`.
 */
export async function provisionAdmin(
  prisma: ProvisioningPrisma,
  input: ProvisionAdminInput,
): Promise<ProvisionAdminResult> {
  const parsedEmail = AdminEmail.safeParse(input.email);
  if (!parsedEmail.success) {
    throw new Error(`Invalid email: ${input.email}`);
  }
  const email = parsedEmail.data;

  const password = input.password ?? generatePassword();
  if (password.length < ADMIN_PASSWORD_MIN_LENGTH) {
    throw new Error(
      `Password must be at least ${ADMIN_PASSWORD_MIN_LENGTH} characters`,
    );
  }

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing && existing.role !== "ADMIN") {
    throw new Error(
      `${email} already exists with role ${existing.role}; refusing to promote`,
    );
  }
  if (existing && !input.resetPassword) {
    throw new Error(
      `${email} is already an admin; pass --reset-password to rotate its password`,
    );
  }

  const passwordHash = await hashPassword(password, input.hashOptions);

  if (existing) {
    const updated = await prisma.user.update({
      where: { id: existing.id },
      data: { passwordHash },
    });
    // A password reset is the incident-response step; any session issued
    // under the old password must die with it.
    await prisma.refreshToken.updateMany({
      where: { userId: existing.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return { id: updated.id, email, password, created: false };
  }

  const created = await prisma.user.create({
    data: {
      email,
      fullName: input.fullName,
      role: "ADMIN",
      roleConfirmedAt: new Date(),
      locale: "en",
      passwordHash,
    },
  });
  return { id: created.id, email, password, created: true };
}

function generatePassword(): string {
  return randomBytes(GENERATED_PASSWORD_BYTES).toString("base64url");
}
