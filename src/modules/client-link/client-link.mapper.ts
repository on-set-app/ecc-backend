import type {
  ClientLinkDetail,
  ClientLinkEntryView,
  ClientLinkSubmissionView,
  ClientLinkView,
} from "@shared";

import {
  entryAudience,
  isEntryVisible,
  linkStatus,
  publicTalentName,
  type EntryAudience,
} from "./client-link.eligibility";
import type {
  ClientLinkDetailRow,
  ClientLinkViewRow,
} from "./client-link.repository";

// =============================================================================
// Producer-side read models (R-18). The producer owns this data, so the PIN
// and the application ids are here; none of it is used by the public page.
// =============================================================================

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

export function toClientLinkView(
  row: ClientLinkViewRow,
  url: string,
  now: Date = new Date(),
): ClientLinkView {
  const audience = entryAudience(row.project, now);
  return {
    id: row.id,
    projectId: row.projectId,
    roleId: row.roleId,
    roleTitle: row.role.title,
    name: row.name,
    url,
    status: linkStatus(row, now),
    expiresAt: row.expiresAt.toISOString(),
    includePhotos: row.includePhotos,
    // Self-tape removed: a constant for builds that still read it.
    includeTapes: false,
    includeNotes: row.includeNotes,
    pin: row.pin,
    entryCount: row._count.entries,
    visibleEntryCount: row.entries.filter((e) =>
      isEntryVisible(e.application, audience),
    ).length,
    viewCount: row.viewCount,
    lastViewedAt: iso(row.lastViewedAt),
    latestSubmissionAt: iso(row.latestSubmissionAt),
    createdAt: row.createdAt.toISOString(),
  };
}

type DetailEntry = ClientLinkDetailRow["entries"][number];

function toEntryView(
  entry: DetailEntry,
  audience: EntryAudience,
): ClientLinkEntryView {
  const { talent } = entry.application;
  const photo = talent.mediaAssets[0];
  return {
    applicationId: entry.application.id,
    position: entry.position,
    talentName: publicTalentName(talent),
    photoUrl: photo ? (photo.thumbUrl ?? photo.url) : null,
    visibleToClient: isEntryVisible(entry.application, audience),
  };
}

function toSubmissionView(
  row: ClientLinkDetailRow,
): ClientLinkSubmissionView | null {
  const latest = row.submissions[0];
  if (!latest) return null;
  const byEntry = new Map(latest.picks.map((p) => [p.entryId, p]));
  // Link order, so the producer reads picks the way the client saw them.
  const picks = row.entries.flatMap((entry) => {
    const pick = byEntry.get(entry.id);
    if (!pick) return [];
    return [
      {
        applicationId: entry.application.id,
        talentName: publicTalentName(entry.application.talent),
        favourite: pick.favourite,
        comment: pick.comment,
      },
    ];
  });
  return {
    reviewerName: latest.reviewerName,
    submittedAt: latest.createdAt.toISOString(),
    picks,
  };
}

export function toClientLinkDetail(
  row: ClientLinkDetailRow,
  url: string,
  now: Date = new Date(),
): ClientLinkDetail {
  const audience = entryAudience(row.project, now);
  return {
    ...toClientLinkView(row, url, now),
    entries: row.entries.map((e) => toEntryView(e, audience)),
    latestSubmission: toSubmissionView(row),
  };
}
