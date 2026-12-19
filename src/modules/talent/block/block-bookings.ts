import type { Prisma } from "@prisma/client";

import { shootEndCutoff } from "@shared";

// =============================================================================
// Which bookings a block cancels (round 4 simplification 02).
// -----------------------------------------------------------------------------
// The talent's ACCEPTED bookings with the producer whose shoot has not ended.
// "Ended" is the booking rule the completion gate and the hub's next-shoot
// card use: the last shoot day is shootEnd, or shootStart for a one-day
// shoot, and it has ended once that Cairo day is over (hasShootEnded /
// shootEndCutoff). A legacy project with no dates has not ended, so its
// booking is cancelled too. One filter for the cascade (block-cascade.ts) and
// the preview (GET /v1/talents/me/block-preview), so the preview lists
// exactly what the block then cancels.
//
// Bookings whose shoot has ended (ACCEPTED or COMPLETED) are not touched: they
// stay as they are, read only while the block lasts (booking-closed.ts).
// =============================================================================

export function bookingsABlockCancels(
  talentId: string,
  producerId: string,
  now: Date,
): Prisma.BookingWhereInput {
  const todayStart = shootEndCutoff(now);
  return {
    talentId,
    producerId,
    status: "ACCEPTED",
    role: {
      project: {
        OR: [
          { shootEnd: { gte: todayStart } },
          { shootEnd: null, shootStart: { gte: todayStart } },
          { shootEnd: null, shootStart: null },
        ],
      },
    },
  };
}
