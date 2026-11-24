import type {
  Booking,
  MediaAsset,
  ProducerProfile,
  Project,
  Role,
  TalentProfile,
} from "@prisma/client";

import type {
  BookingProducerPreview,
  BookingRolePreview,
  BookingTalentPreview,
  BookingView,
  ConflictInfo,
} from "@shared";

import { publishedLocation } from "../project/published-location";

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
};

function pickPrimaryPhoto(media: MediaAsset[]): string | null {
  const primary = media.find(
    (m) => m.isPrimary && m.kind === "IMAGE" && m.deletedAt === null,
  );
  return primary?.url ?? null;
}

/**
 * Who is reading this booking. Drives the address reveal and nothing else.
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
 */
export function toBookingView(
  booking: BookingWithEmbeds,
  embed: "none" | "talent" | "producer" | "full" | "role" = "full",
  opts: { viewer?: BookingViewer; conflict?: ConflictInfo | null } = {},
): BookingView {
  const embedRole = embed !== "none";
  const embedTalent = embed === "producer" || embed === "full";
  const embedProducer = embed === "talent" || embed === "full";
  const revealAddress = canRevealAddress(
    booking.status,
    opts.viewer ?? "unknown",
  );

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
    issuedAt: booking.issuedAt.toISOString(),
    acceptedAt: booking.acceptedAt?.toISOString() ?? null,
    declinedAt: booking.declinedAt?.toISOString() ?? null,
    cancelledAt: booking.cancelledAt?.toISOString() ?? null,
    completedAt: booking.completedAt?.toISOString() ?? null,
    role: embedRole ? toBookingRolePreview(booking.role, revealAddress) : null,
    talent: embedTalent ? toBookingTalentPreview(booking.talent) : null,
    producer: embedProducer ? toBookingProducerPreview(booking.producer) : null,
    // ON-SET Phase 6. `null` means unanswered — it is NOT a claim that the
    // talent went unpaid, and no read path may render it as one.
    paidOnTime: booking.paidOnTime ?? null,
    paidOnTimeAt: booking.paidOnTimeAt?.toISOString() ?? null,
    // ON-SET Phase 8. `null` means NOT COMPUTED — only the talent-side read of
    // an ISSUED offer passes a real check, because that is the one moment the
    // answer changes a decision. It is not the same as `{status: 'NONE'}`.
    conflict: opts.conflict ?? null,
  };
}
