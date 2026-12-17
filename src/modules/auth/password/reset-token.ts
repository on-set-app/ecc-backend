import { createHash, randomBytes } from "node:crypto";

import type { PrismaService } from "../../../infra/prisma/prisma.service";

import {
  RESET_TOKEN_BYTES,
  RESET_TOKEN_RETENTION_AFTER_EXPIRY_SECONDS,
} from "./password.constants";

/**
 * A new reset token: 32 random bytes, base64url (RFC 4648 §5) without
 * padding — exactly 43 characters of [A-Za-z0-9_-], never "+", "/" or "="
 * (Node's "base64url" encoding omits the padding). The reset page forwards
 * only [A-Za-z0-9-_.~]{16,256}, so this passes unchanged. Only its SHA-256
 * is stored.
 */
export function newResetToken(): string {
  return randomBytes(RESET_TOKEN_BYTES).toString("base64url");
}

/** What PasswordResetToken.tokenHash stores: SHA-256, lowercase hex. */
export function hashResetToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/**
 * The emailed link, exactly `${base}?token=<token>` (the base carries no
 * query string; env.schema refuses one).
 */
export function resetLink(base: string, token: string): string {
  return `${base}?token=${token}`;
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
