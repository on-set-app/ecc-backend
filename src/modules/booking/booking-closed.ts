import type { Prisma } from "@prisma/client";

import { BookingClosedError } from "../../common/errors/domain-errors";

// =============================================================================
// A booking is CLOSED while its talent has blocked its producer (round 4
// simplification 02).
// -----------------------------------------------------------------------------
// The block list is TalentProfile.blockedProducers, the array every block
// reader uses. While the producer is on it, no booking action between the two
// works, for either side: a new offer, accept, decline, cancel, complete, the
// paid attestation and a rating all answer 403 BOOKING_CLOSED. Reads still
// work. An unblock takes the producer off the list and the actions work again
// on whatever the bookings still are (a cancelled one stays cancelled).
//
// Each action checks twice:
//   - before its state checks, from the row it already read
//     (`isBookingClosed`), so the answer is BOOKING_CLOSED whatever state the
//     booking is in;
//   - inside its transaction, right after its first row lock
//     (`assertBookingOpen`). The block takes the talent row and then the
//     pair's Application rows; booking actions take the Application row (a
//     rating takes the talent row; a completion takes the talent row and
//     then the Application row, talent profile phase B4). Whichever gets
//     there first, the other waits for it to commit and then reads what it
//     did.
// =============================================================================

/** The pair a booking (or an offer about to be one) belongs to. */
export interface BookingPair {
  readonly talentId: string;
  readonly producerId: string;
}

/** Has the talent blocked the producer? One indexed row read. */
export async function isPairBlocked(
  db: Prisma.TransactionClient,
  { talentId, producerId }: BookingPair,
): Promise<boolean> {
  const listed = await db.talentProfile.count({
    where: { id: talentId, blockedProducers: { has: producerId } },
  });
  return listed > 0;
}

/** Throws 403 BOOKING_CLOSED while the pair is blocked. */
export async function assertBookingOpen(
  db: Prisma.TransactionClient,
  pair: BookingPair,
): Promise<void> {
  if (await isPairBlocked(db, pair)) throw new BookingClosedError();
}

/** The same rule on a booking row already read with its talent. */
export function isBookingClosed(booking: {
  readonly producerId: string;
  readonly talent: { readonly blockedProducers: readonly string[] };
}): boolean {
  return booking.talent.blockedProducers.includes(booking.producerId);
}

/**
 * Prisma filter for reads scoped to one producer: the talent has NOT blocked
 * them. Producer-facing booked counts and flags use it.
 */
export function talentHasNotBlocked(
  producerId: string,
): Prisma.TalentProfileWhereInput {
  return { NOT: { blockedProducers: { has: producerId } } };
}
