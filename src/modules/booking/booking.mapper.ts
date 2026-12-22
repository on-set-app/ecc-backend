import type {
  Booking,
  MediaAsset,
  ProducerProfile,
  Project,
  Role,
  TalentProfile,
} from "@prisma/client";

import {
  toPlatformDay,
  type BookingProducerPreview,
  type BookingRolePreview,
  type BookingTalentPreview,
  type BookingView,
} from "@shared";

import { publishedLocation } from "../project/published-location";

import { isBookingClosed } from "./booking-closed";

// =============================================================================
// Booking read-model assembly.
// -----------------------------------------------------------------------------
// Mirrors the application mapper pattern: the repository fetches the row
// with all joins it needs, this module projects to the wire shape. Embeds
// are computed eagerly because the data is already in memory.
// =============================================================================

export type BookingWithEmbeds = Booking & {
  role: Role & { project: Project };
  talent: TalentProfile & { mediaAssets: MediaAsset[] };
  producer: ProducerProfile;
  // Bookings and messages phase: loaded by the booking repository's reads
  // (BookingView.threadId); absent on other paths (the thread offer card).
  application?: { thread: { id: string } | null };
};

function pickPrimaryPhoto(media: MediaAsset[]): string | null {
  const primary = media.find(
    (m) => m.isPrimary && m.kind === "IMAGE" && m.deletedAt === null,
  );
  return primary?.url ?? null;
}

/**
 * Who is reading this booking. Drives the address reveal and, since round 4
 * simplification 02, `cancelReasonCode` (the talent's only) and
 * `cancelledByViewer`, nothing else.
 *
 * `'unknown'` is the default everywhere, and it reveals nothing. A reveal
 * rule that fails open is a reveal rule that will eventually be got wrong at
 * one call site and leak on every read through it.
 */
export type BookingViewer = "talent" | "producer" | "unknown";

/**
 * ON-SET Phase 8 — may this reader see the shoot's street address?
 *
 * Two conditions, both required:
 *   1. the reader is the booked talent (a producer reads their own project's
 *      address from ProjectView; nobody else has any claim to it), and
 *   2. the booking is ACCEPTED or COMPLETED — the talent has actually agreed
 *      to be there. On an ISSUED offer nobody has established a reason to
 *      hand out a location, and on a DECLINED or CANCELLED one the reason
 *      that existed has been withdrawn.
 *
 * The rule lives here, once, rather than at each call site: the call sites
 * know who is asking, and that is the only thing they should have to decide.
 */
function canRevealAddress(
  status: Booking["status"],
  viewer: BookingViewer,
): boolean {
  if (viewer !== "talent") return false;
  return status === "ACCEPTED" || status === "COMPLETED";
}

/**
 * Profile phase B2 — may this read carry the talent's allergies?
 *
 * Only the producer's single-booking read asks (`opts.talentAllergies`), and
 * only an ACCEPTED booking answers: the producer needs it to keep the talent
 * safe on a shoot the talent agreed to, not before (ISSUED) and not after
 * (DECLINED, CANCELLED, COMPLETED). A talent who has blocked the producer has
 * withdrawn from them, so a closed booking does not answer either. Every
 * other read leaves the key out, whatever its status.
 */
function canRevealTalentAllergies(
  booking: Pick<BookingWithEmbeds, "status" | "producerId" | "talent">,
  viewer: BookingViewer,
  requested: boolean,
): boolean {
  return (
    requested &&
    viewer === "producer" &&
    booking.status === "ACCEPTED" &&
    !isBookingClosed(booking)
  );
}

/**
 * UX phase B3b — may this read carry the producer's phone?
 *
 * The talent-side mirror of canRevealTalentAllergies: only the talent's own
 * reads ask (`opts.producerPhone`, looked up by the caller), and only an
 * ACCEPTED booking the talent has not closed by a block answers. Before
 * (ISSUED) contact goes through the platform; after (DECLINED, CANCELLED,
 * COMPLETED) the reason for it is gone.
 */
export function canRevealProducerPhone(
  booking: Pick<BookingWithEmbeds, "status" | "producerId" | "talent">,
  viewer: BookingViewer,
): boolean {
  return (
    viewer === "talent" &&
    booking.status === "ACCEPTED" &&
    !isBookingClosed(booking)
  );
}

export function toBookingRolePreview(
  role: Role & { project: Project },
  revealAddress = false,
): BookingRolePreview {
  return {
    id: role.id,
    title: role.title,
    projectId: role.projectId,
    projectTitle: role.project.title,
    category: role.category,
    // A booking exists only on a project that passed submit, so both are set;
    // see published-location.ts for the explicit fallback.
    ...publishedLocation(role.project),
    addressLine: revealAddress ? role.project.addressLine : null,
    // The pin is the address in another form — same flag, same audience.
    lat: revealAddress ? role.project.lat : null,
    lng: revealAddress ? role.project.lng : null,
    shootStart: role.project.shootStart?.toISOString() ?? null,
    shootEnd: role.project.shootEnd?.toISOString() ?? null,
    shootMode: role.project.shootMode,
    shootDays: role.project.shootDays,
  };
}

export function toBookingTalentPreview(
  talent: TalentProfile & { mediaAssets: MediaAsset[] },
): BookingTalentPreview {
  return {
    id: talent.id,
    displayName: talent.displayName,
    primaryPhotoUrl: pickPrimaryPhoto(talent.mediaAssets ?? []),
    city: talent.city,
    governorate: talent.governorate,
  };
}

export function toBookingProducerPreview(
  producer: ProducerProfile,
): BookingProducerPreview {
  return {
    id: producer.id,
    companyName: producer.companyName,
    verified: producer.verified,
  };
}

/**
 * Round 4 simplification 02: did the reader's own action cancel it? The
 * producer's cancel, reject or un-shortlist (PRODUCER) for the producer; a
 * withdrawal (TALENT) for the talent. A block (BLOCKED: the talent blocked,
 * they did not cancel), a platform cancel (SYSTEM) and an old row the
 * backfill could not attribute (null) read false for both, so neither side
 * is told "You cancelled" for something they did not do.
 */
function cancelledByViewer(
  booking: Pick<BookingWithEmbeds, "status" | "cancelReasonCode">,
  viewer: BookingViewer,
): boolean {
  if (booking.status !== "CANCELLED") return false;
  if (viewer === "producer") return booking.cancelReasonCode === "PRODUCER";
  if (viewer === "talent") return booking.cancelReasonCode === "TALENT";
  return false;
}

/** UX phase B8: a stored DATE (00:00Z of the day) as its `YYYY-MM-DD`. */
function toDay(date: Date | null): string | null {
  return date ? date.toISOString().slice(0, 10) : null;
}

/**
 * UX phase B8: the reply-by day has ended in Cairo. The day itself is still
 * on time, like an apply deadline. Informational only.
 */
export function hasReplyByPassed(replyBy: string | null, now: Date): boolean {
  return replyBy !== null && replyBy < toPlatformDay(now);
}

/**
 * Project a Booking row to the wire shape. The embed parameter mirrors the
 * application mapper:
 *   - 'talent'   → embeds role + producer (talent's bookings list)
 *   - 'producer' → embeds role + talent (producer's bookings list)
 *   - 'full'     → embeds everything (single-detail screen + write responses)
 *   - 'role'     → embeds role only; talent + producer null. Used by the
 *                  thread offer card, where the counterparty already lives
 *                  in the thread header so the party previews are redundant.
 *   - 'none'     → no embeds (rare; mostly for listing tests)
 *
 * `embed` deliberately does NOT decide the address reveal. It describes which
 * previews to attach, and 'full' is used by write responses read by both
 * parties — inferring the audience from it would reveal a producer's shoot
 * address to whoever happened to trigger the write. Pass `opts.viewer`.
 *
 * `opts.side` names the reading side where the address must still stay
 * hidden (the thread offer card): it drives `cancelReasonCode` and
 * `cancelledByViewer` only. It defaults to `opts.viewer`.
 *
 * `opts.talentAllergies` is set by GET /v1/bookings/:id alone; see
 * canRevealTalentAllergies.
 *
 * `opts.producerPhone` (UX phase B3b) is set by the talent's own reads
 * alone (GET /v1/bookings/me and /v1/bookings/me/:id): the project owner's
 * account phone, or null. See canRevealProducerPhone.
 */
export function toBookingView(
  booking: BookingWithEmbeds,
  embed: "none" | "talent" | "producer" | "full" | "role" = "full",
  opts: {
    viewer?: BookingViewer;
    side?: BookingViewer;
    talentAllergies?: boolean;
    producerPhone?: string | null;
  } = {},
): BookingView {
  const embedRole = embed !== "none";
  const embedTalent = embed === "producer" || embed === "full";
  const embedProducer = embed === "talent" || embed === "full";
  const revealAddress = canRevealAddress(
    booking.status,
    opts.viewer ?? "unknown",
  );
  const side = opts.side ?? opts.viewer ?? "unknown";
  const replyBy = toDay(booking.replyBy);

  return {
    id: booking.id,
    applicationId: booking.applicationId,
    roleId: booking.roleId,
    talentId: booking.talentId,
    producerId: booking.producerId,
    status: booking.status,
    agreedPayStatus: booking.agreedPayStatus,
    agreedPayAmountEgp: booking.agreedPayAmountEgp,
    note: booking.note ?? null,
    declineReason: booking.declineReason ?? null,
    cancellationReason: booking.cancellationReason ?? null,
    // Round 4 simplification 02: that the talent's block cancelled it is the
    // talent's to know only. The producer, and an 'unknown' reader, get null.
    cancelReasonCode:
      side === "talent" &&
      booking.status === "CANCELLED" &&
      booking.cancelReasonCode === "BLOCKED"
        ? "BLOCKED"
        : null,
    cancelledByViewer: cancelledByViewer(booking, side),
    // Neutral, same for both sides: no action works while it is true.
    closed: isBookingClosed(booking),
    issuedAt: booking.issuedAt.toISOString(),
    acceptedAt: booking.acceptedAt?.toISOString() ?? null,
    declinedAt: booking.declinedAt?.toISOString() ?? null,
    cancelledAt: booking.cancelledAt?.toISOString() ?? null,
    completedAt: booking.completedAt?.toISOString() ?? null,
    role: embedRole ? toBookingRolePreview(booking.role, revealAddress) : null,
    talent: embedTalent ? toBookingTalentPreview(booking.talent) : null,
    producer: embedProducer ? toBookingProducerPreview(booking.producer) : null,
    // Profile phase B2: the key exists only when revealed, never as null.
    ...(canRevealTalentAllergies(
      booking,
      opts.viewer ?? "unknown",
      opts.talentAllergies === true,
    )
      ? { talentAllergies: booking.talent.allergies ?? null }
      : {}),
    // UX phase B3b: the key exists only on the talent's own reads, null
    // unless revealed.
    ...(opts.producerPhone !== undefined &&
      opts.viewer === "talent" && {
        producerPhone: canRevealProducerPhone(booking, opts.viewer)
          ? opts.producerPhone
          : null,
      }),
    // ON-SET Phase 6. `null` means unanswered — it is NOT a claim that the
    // talent went unpaid, and no read path may render it as one.
    paidOnTime: booking.paidOnTime ?? null,
    paidOnTimeAt: booking.paidOnTimeAt?.toISOString() ?? null,
    // UX phase B8: the offer's extra terms and the talent's own stamps, the
    // same for both sides (and on the thread offer card).
    replyBy,
    replyByPassed: hasReplyByPassed(replyBy, new Date()),
    usageTerms: booking.usageTerms ?? null,
    talentAttendanceConfirmedAt:
      booking.talentAttendanceConfirmedAt?.toISOString() ?? null,
    talentCompletedAt: booking.talentCompletedAt?.toISOString() ?? null,
    // Bookings and messages phase: the shoot plan, the same for both sides.
    callTime: booking.callTime?.toISOString() ?? null,
    prepNotes: booking.prepNotes ?? null,
    // The key exists only when the read loaded the thread.
    ...(booking.application !== undefined && {
      threadId: booking.application.thread?.id ?? null,
    }),
    // Deprecated (round 4 set 2): the Calendar is gone, nothing is checked.
    conflict: null,
  };
}
