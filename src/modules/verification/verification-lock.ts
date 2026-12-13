import type { Prisma } from "@prisma/client";

/**
 * Serialise every verification write for one user: Didit session start and
 * reconcile, filing a request, an admin decision and the producer approval
 * bookkeeping, and the expiry cron. Transaction-scoped, so it is released at
 * commit or rollback.
 *
 * The key keeps Didit's original `didit:<userId>` so the camera flow and the
 * upload flow share one lock. Without it, two admins approving a company's
 * last two documents at once would each see only their own approval and
 * neither would grant the badge.
 *
 * Run every transaction that takes it with VERIFICATION_LOCK_TX.
 */
export async function lockVerificationsOf(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`didit:${userId}`}))`;
}

/**
 * Options for a transaction that takes `lockVerificationsOf`. A Didit start
 * or reconcile holds the lock across a call to Didit (up to 8 s, see
 * didit.client), so a transaction waiting behind it needs more than
 * Prisma's default 5 s, or an admin's decision times out.
 */
export const VERIFICATION_LOCK_TX = {
  timeout: 20_000,
} as const satisfies { timeout: number };
