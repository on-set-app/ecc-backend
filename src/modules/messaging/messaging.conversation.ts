import type { ApplicationStatus, BookingStatus } from "@prisma/client";

import { ConversationStatuses, type ConversationStatus } from "@shared";

// =============================================================================
// Conversation status as a function of booking state (QA 2026-11-02).
// -----------------------------------------------------------------------------
// The thread's status used to be moved by whichever booking event's listener
// ran, so events landing out of order (cancel, then an immediate re-offer)
// left a thread ARCHIVED and closed next to a live offer — and a later
// accept could not reopen it. It is now DERIVED from the application and its
// latest booking, read under a row lock, so the last listener to run always
// writes the answer for the committed state:
//
//   application REJECTED / WITHDRAWN  → ARCHIVED, closed
//   no booking yet                    → unchanged
//   latest ACCEPTED                   → CONFIRMED, open (contact revealed)
//   latest COMPLETED                  → ARCHIVED, closed
//   latest CANCELLED after acceptance → ARCHIVED, closed (raw contact
//                                       details already flowed)
//   latest ISSUED / DECLINED /
//     CANCELLED before acceptance     → PENDING, open (redaction resumes)
// =============================================================================

export interface DerivedConversation {
  readonly status: ConversationStatus;
  readonly open: boolean;
}

export interface LatestBookingState {
  readonly status: BookingStatus;
  readonly acceptedAt: Date | null;
}

export function deriveConversation(
  applicationStatus: ApplicationStatus,
  latest: LatestBookingState | null,
): DerivedConversation | null {
  if (applicationStatus === "REJECTED" || applicationStatus === "WITHDRAWN") {
    return { status: ConversationStatuses.Archived, open: false };
  }
  if (!latest) return null;
  switch (latest.status) {
    case "ACCEPTED":
      return { status: ConversationStatuses.Confirmed, open: true };
    case "COMPLETED":
      return { status: ConversationStatuses.Archived, open: false };
    case "CANCELLED":
      return latest.acceptedAt
        ? { status: ConversationStatuses.Archived, open: false }
        : { status: ConversationStatuses.Pending, open: true };
    default:
      return { status: ConversationStatuses.Pending, open: true };
  }
}

/**
 * QA 2026-11-02 (N-3): the answer for a thread a block closed, once the block
 * is lifted. A block can close a shortlisted thread before any booking
 * exists, where deriveConversation has no opinion; a still-shortlisted
 * application means the conversation is live (PENDING, redacted). Every
 * other state defers to deriveConversation.
 */
export function deriveConversationAfterUnblock(
  applicationStatus: ApplicationStatus,
  latest: LatestBookingState | null,
): DerivedConversation | null {
  const derived = deriveConversation(applicationStatus, latest);
  if (derived) return derived;
  return applicationStatus === "SHORTLISTED"
    ? { status: ConversationStatuses.Pending, open: true }
    : null;
}
