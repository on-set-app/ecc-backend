import type { TapeRequest } from '@prisma/client';

import type { TapeRequestStatus, TapeRequestView } from '@shared';

import type { TapeRequestWithEmbeds } from './tape.repository';

export function toTapeRequestView(
  tr: TapeRequestWithEmbeds | TapeRequest,
): TapeRequestView {
  const embeds = tr as Partial<TapeRequestWithEmbeds>;
  const role = embeds.application?.role;
  const headshot = embeds.talent?.mediaAssets?.[0];
  return {
    id: tr.id,
    applicationId: tr.applicationId,
    talentId: tr.talentId,
    producerId: tr.producerId,
    status: tr.status as TapeRequestStatus,
    instructions: tr.instructions,
    sides: tr.sides ?? null,
    dueAt: tr.dueAt?.toISOString() ?? null,
    videoUrl: tr.videoUrl ?? null,
    thumbUrl: tr.thumbUrl ?? null,
    durationMs: tr.durationMs ?? null,
    declineReason: tr.declineReason ?? null,
    createdAt: tr.createdAt.toISOString(),
    submittedAt: tr.submittedAt?.toISOString() ?? null,
    declinedAt: tr.declinedAt?.toISOString() ?? null,
    cancelledAt: tr.cancelledAt?.toISOString() ?? null,
    role: role
      ? {
          id: role.id,
          title: role.title,
          projectId: role.projectId,
          projectTitle: role.project.title,
        }
      : null,
    producer: embeds.producer
      ? {
          id: embeds.producer.id,
          companyName: embeds.producer.companyName,
          verified: embeds.producer.verified,
        }
      : null,
    talent: embeds.talent
      ? {
          id: embeds.talent.id,
          displayName: embeds.talent.displayName,
          primaryPhotoUrl: headshot ? (headshot.thumbUrl ?? headshot.url) : null,
        }
      : null,
  };
}
