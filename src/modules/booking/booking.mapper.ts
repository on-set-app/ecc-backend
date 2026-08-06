import type {
  Booking,
  MediaAsset,
  ProducerProfile,
  Project,
  Role,
  TalentProfile,
} from '@prisma/client';

import type {
  BookingProducerPreview,
  BookingRolePreview,
  BookingTalentPreview,
  BookingView,
} from '@shared';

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
    (m) => m.isPrimary && m.kind === 'IMAGE' && m.deletedAt === null,
  );
  return primary?.url ?? null;
}

export function toBookingRolePreview(
  role: Role & { project: Project },
): BookingRolePreview {
  return {
    id: role.id,
    title: role.title,
    projectId: role.projectId,
    projectTitle: role.project.title,
    category: role.category,
    city: role.project.city,
    governorate: role.project.governorate,
    shootStart: role.project.shootStart?.toISOString() ?? null,
    shootEnd: role.project.shootEnd?.toISOString() ?? null,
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
 */
export function toBookingView(
  booking: BookingWithEmbeds,
  embed: 'none' | 'talent' | 'producer' | 'full' | 'role' = 'full',
): BookingView {
  const embedRole = embed !== 'none';
  const embedTalent = embed === 'producer' || embed === 'full';
  const embedProducer = embed === 'talent' || embed === 'full';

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
    role: embedRole ? toBookingRolePreview(booking.role) : null,
    talent: embedTalent ? toBookingTalentPreview(booking.talent) : null,
    producer: embedProducer ? toBookingProducerPreview(booking.producer) : null,
    // ON-SET Phase 6. `null` means unanswered — it is NOT a claim that the
    // talent went unpaid, and no read path may render it as one.
    paidOnTime: booking.paidOnTime ?? null,
    paidOnTimeAt: booking.paidOnTimeAt?.toISOString() ?? null,
  };
}
