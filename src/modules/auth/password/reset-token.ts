import { createHash } from "node:crypto";

import type { PrismaService } from "../../../infra/prisma/prisma.service";

import { RESET_TOKEN_RETENTION_AFTER_EXPIRY_SECONDS } from "./password.constants";

// UX phase B1: reset links are no longer issued (forgot emails a 6-digit
// code). A link emailed before that still resets until it expires; these
// helpers serve those, and the sweep, until the table is dropped.

/** What PasswordResetToken.tokenHash stores: SHA-256, lowercase hex. */
export function hashResetToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/**
 * The hourly auth sweep (AuthRateLimitSweepCron): deletes reset tokens that
 * expired more than RESET_TOKEN_RETENTION_AFTER_EXPIRY_SECONDS ago, used or
 * not. Until then an unused one still answers RESET_TOKEN_EXPIRED; after,
 * RESET_TOKEN_INVALID. Returns how many rows went.
 */
export async function deleteStalePasswordResetTokens(
  prisma: Pick<PrismaService, "passwordResetToken">,
  now: Date,
): Promise<number> {
  const cutoff = new Date(
    now.getTime() - RESET_TOKEN_RETENTION_AFTER_EXPIRY_SECONDS * 1000,
  );
  const { count } = await prisma.passwordResetToken.deleteMany({
    where: { expiresAt: { lt: cutoff } },
  });
  return count;
}
