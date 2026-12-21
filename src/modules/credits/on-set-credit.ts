import type { Prisma } from "@prisma/client";

/**
 * The bookings that are a talent's On-Set credits: COMPLETED, with a
 * completion time, on a project that is not deleted. The one definition the
 * credits panel (CreditsRepository) and readiness (talent/helpers/readiness)
 * both count, so "at least one credit" means what the profile shows.
 */
export const ON_SET_CREDIT_WHERE = {
  status: "COMPLETED",
  completedAt: { not: null },
  role: { project: { deletedAt: null } },
} as const satisfies Prisma.BookingWhereInput;
