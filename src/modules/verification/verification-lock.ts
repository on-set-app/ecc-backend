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
 */
export async function lockVerificationsOf(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`didit:${userId}`}))`;
}
