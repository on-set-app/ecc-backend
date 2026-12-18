import type {
  BookingCancelReason,
  BookingStatus,
  Prisma,
} from "@prisma/client";

// =============================================================================
// The cancel write, on a transaction client.
// -----------------------------------------------------------------------------
// One write for every cancellation, so a producer's cancel
// (BookingRepository.cancelInTransaction) and a block's (block-cascade.ts,
// round 4 simplification 02) leave the related rows the same way:
//
//   Booking      → CANCELLED with cancelledAt and who cancelled it
//                  (cancelReasonCode: PRODUCER or BLOCKED), guarded on the
//                  status the caller read, so it fails rather than overwrite
//                  a move it never saw
//   Application  → cancelledBookingCount + 1, and BOOKED → SHORTLISTED when
//                  the booking had been accepted (the seat it held is free
//                  again: a role's seats are counted from its ACCEPTED and
//                  COMPLETED bookings, see FILLED_BOOKING_STATUSES)
//
// The caller holds the Application row lock (Role → Application → Booking,
// the order every booking transition takes).
// =============================================================================

export interface CancelBookingArgs {
  readonly bookingId: string;
  readonly applicationId: string;
  readonly expectedStatus: BookingStatus;
  /** Free text the talent sees; null for a block. */
  readonly cancellationReason: string | null;
  /** Who cancelled: PRODUCER for their cancel, BLOCKED for a block. */
  readonly cancelReasonCode: BookingCancelReason;
  readonly now: Date;
}

/** True when the booking moved; false when it was no longer `expectedStatus`. */
export async function cancelBookingInTx(
  tx: Prisma.TransactionClient,
  args: CancelBookingArgs,
): Promise<boolean> {
  const moved = await tx.booking.updateMany({
    where: { id: args.bookingId, status: args.expectedStatus },
    data: {
      status: "CANCELLED",
      cancelledAt: args.now,
      cancellationReason: args.cancellationReason,
      cancelReasonCode: args.cancelReasonCode,
    },
  });
  if (moved.count === 0) return false;
  await tx.application.update({
    where: { id: args.applicationId },
    data: {
      cancelledBookingCount: { increment: 1 },
      ...(args.expectedStatus === "ACCEPTED" ? { status: "SHORTLISTED" } : {}),
    },
  });
  return true;
}
