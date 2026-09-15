import type { TapeRequest } from "@prisma/client";

import type {
  TapeRequestStatus,
  TapeRequestView,
  TapeSlateSnapshot,
} from "@shared";
import {
  TAPE_LIMIT_SEC_DEFAULT,
  TAPE_RETENTION_DAYS,
  TapeSlateSnapshot as TapeSlateSnapshotSchema,
} from "@shared";

import type { TapeRequestWithEmbeds } from "./tape.repository";

// =============================================================================
// Resolved streaming URLs for one request.
//
// The mapper stays SYNCHRONOUS on purpose. Signing is async, and an async
// mapper called from list paths would serialise one await per row. The
// service resolves every URL for a page up front (Promise.all) and hands the
// results in, so the fan-out is explicit and batched at the call site
// instead of hidden inside a .map().
//
// Both fields are null when the caller is not entitled to stream — see
// TapeService.resolveStreamUrls. Redaction nulls fields; it never changes
// the response shape.
// =============================================================================
export interface TapeStreamUrls {
  readonly videoUrl: string | null;
  readonly thumbUrl: string | null;
}

export const NO_TAPE_STREAM: TapeStreamUrls = {
  videoUrl: null,
  thumbUrl: null,
};

export function toTapeRequestView(
  tr: TapeRequestWithEmbeds | TapeRequest,
  urls: TapeStreamUrls = NO_TAPE_STREAM,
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
    // NULL in the column means "service default" — resolved here so no
    // client reimplements the fallback and drifts from it.
    tapeLimitSec: tr.tapeLimitSec ?? TAPE_LIMIT_SEC_DEFAULT,
    videoUrl: urls.videoUrl,
    thumbUrl: urls.thumbUrl,
    durationMs: tr.durationMs ?? null,
    declineReason: tr.declineReason ?? null,
    createdAt: tr.createdAt.toISOString(),
    submittedAt: tr.submittedAt?.toISOString() ?? null,
    declinedAt: tr.declinedAt?.toISOString() ?? null,
    cancelledAt: tr.cancelledAt?.toISOString() ?? null,
    slate: parseSlate(tr.slateSnapshot),
    watchedAt: tr.watchedAt?.toISOString() ?? null,
    // Forward-looking: when the media WILL be swept. `expiredAt` is the
    // past-tense column the sweep stamps; the two must not be conflated.
    expiresAt: projectedExpiry(tr.submittedAt),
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
          primaryPhotoUrl: headshot
            ? (headshot.thumbUrl ?? headshot.url)
            : null,
        }
      : null,
  };
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Null until submitted — an unsubmitted request has no media to expire. */
function projectedExpiry(submittedAt: Date | null): string | null {
  if (!submittedAt) return null;
  return new Date(
    submittedAt.getTime() + TAPE_RETENTION_DAYS * MS_PER_DAY,
  ).toISOString();
}

/**
 * jsonb is untyped at the database boundary. A slate written by an older
 * build (or hand-edited) must degrade to null rather than 500 the whole
 * request — same tolerance the talent mapper applies to socialLinks.
 */
function parseSlate(raw: unknown): TapeSlateSnapshot | null {
  if (raw === null || raw === undefined) return null;
  const parsed = TapeSlateSnapshotSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}
