import type {
  Application,
  Booking,
  MediaAsset,
  Project,
  Role,
  TalentProfile,
} from "@prisma/client";

import {
  genderIdentityOf,
  genderOf,
  TALENT_MIN_AGE_YEARS,
  type ApplicationRolePreview,
  type ApplicationSkillMatch,
  type ApplicationTalentPreview,
  type ApplicationView,
} from "@shared";

import { isGuardianManaged } from "../guardian/minor-reach";
import { toMediaAssetView } from "../media/media.mapper";

// =============================================================================
// Application read-model assembly.
// -----------------------------------------------------------------------------
// The Prisma row carries the full `role` + `talent` relations (loaded by the
// repository in one query). We project them to the compact preview shapes
// the API exposes — never returning the raw Prisma types — so the
// transport schema is a pure function of @shared, not of the DB schema.
// =============================================================================

export type ApplicationWithEmbeds = Application & {
  role: Role & { project: Project };
  talent: TalentProfile & {
    mediaAssets: MediaAsset[];
    // Update 5: on every read through APPLICATION_EMBEDS.
    user?: { erasedAt: Date | null } | null;
  };
  // Sprint 5: Optional. The repository's single reads and the talent's own
  // list include the latest non-DECLINED booking so the wire view can
  // expose `activeBookingId` (the app's application screen reads it from
  // GET /applications/me). The producer's lists omit it (cost) and report
  // null. Its status becomes `activeBookingStatus`.
  bookings?: Pick<Booking, "id" | "status">[];
  // Present on every read that uses APPLICATION_EMBEDS; absent on bare
  // write responses, which then report no thread.
  thread?: { id: string } | null;
};

export function ageFrom(dob: Date | null): number | null {
  if (!dob) return null;
  const now = new Date();
  let age = now.getUTCFullYear() - dob.getUTCFullYear();
  const monthDiff = now.getUTCMonth() - dob.getUTCMonth();
  if (
    monthDiff < 0 ||
    (monthDiff === 0 && now.getUTCDate() < dob.getUTCDate())
  ) {
    age -= 1;
  }
  return age;
}

/**
 * The applicant's age as the producer sees it: null when the talent hides it
 * or is a minor, by the flag or by a date of birth under 18 (the apply guard's
 * test). Everyone else keeps the exact age. docs/privacy/applicant-hidden-age.md
 */
export function applicantAge(
  talent: Pick<TalentProfile, "dob" | "hideAge" | "isMinor">,
): number | null {
  if (talent.hideAge || talent.isMinor) return null;
  const age = ageFrom(talent.dob);
  return age !== null && age < TALENT_MIN_AGE_YEARS ? null : age;
}

function pickPrimaryPhoto(media: MediaAsset[]): string | null {
  const primary = media.find(
    (m) => m.isPrimary && m.kind === "IMAGE" && m.deletedAt === null,
  );
  // Application rows render the photo as a small avatar — prefer the
  // thumbnail; fall back to full-size for legacy rows without one.
  return primary?.thumbUrl ?? primary?.url ?? null;
}

export function toTalentPreview(
  talent: TalentProfile & {
    mediaAssets: MediaAsset[];
    user?: { erasedAt: Date | null } | null;
  },
): ApplicationTalentPreview {
  // Update 5: an erased account's tombstone has no name or photo left, and
  // its required columns hold placeholders (an epoch birth date, the first
  // gender) that must not read as facts. Its kept applications (the
  // withdrawals the producer was told about) read as a deleted account.
  if (talent.user?.erasedAt) {
    return {
      id: talent.id,
      displayName: "",
      primaryPhotoUrl: null,
      city: "",
      governorate: "",
      ageYears: null,
      gender: null,
      categories: [],
      highlightSkills: [],
      isMinor: false,
      verifiedAt: null,
      accountDeleted: true,
    };
  }
  return {
    id: talent.id,
    displayName: talent.displayName,
    primaryPhotoUrl: pickPrimaryPhoto(talent.mediaAssets ?? []),
    city: talent.city,
    governorate: talent.governorate,
    ageYears: applicantAge(talent),
    // UX phase B3a: the list shipped builds know, and the new list.
    gender: genderOf(talent.gender),
    genderIdentity: genderIdentityOf(talent.gender),
    categories: [...talent.categories],
    // Highlight = first 3 skills. Sprint 4 schema uses bare strings; once
    // SkillProficiencyChip ships with levels (Sprint 5), pick top by level.
    highlightSkills: talent.skills.slice(0, 3),
    isMinor: talent.isMinor,
    // ON-SET Phase 6 filled this in. It was hardcoded null from Sprint 4
    // until talent identity verification existed; it is now the government-ID
    // approval timestamp, and the primary key of the trust-first sort.
    verifiedAt: talent.idVerifiedAt ? talent.idVerifiedAt.toISOString() : null,
    // UX phase B7
    ...(isGuardianManaged(talent) && { guardianManaged: true as const }),
    // Update 5: deleted, not yet erased (the 30-day window): the name and
    // photo still show, with the flag.
    ...(talent.deletedAt !== null && { accountDeleted: true as const }),
  };
}

export function toRolePreview(
  role: Role & { project: Project },
): ApplicationRolePreview {
  return {
    id: role.id,
    title: role.title,
    projectId: role.projectId,
    projectTitle: role.project.title,
    category: role.category,
    shootStart: role.project.shootStart?.toISOString() ?? null,
    shootEnd: role.project.shootEnd?.toISOString() ?? null,
    shootMode: role.project.shootMode,
    shootDays: role.project.shootDays,
    applyDeadline: role.project.applyDeadline?.toISOString() ?? null,
  };
}

/**
 * Read the stored hit counts back with the role's list sizes beside them.
 *
 * The hits are denormalised columns, not recomputed here: they are the sort
 * keys the producer's order was built from, so a number rendered on the row
 * that disagreed with the position of that row would be worse than no
 * number at all.
 */
function toSkillMatch(app: Application, role: Role): ApplicationSkillMatch {
  return {
    requiredHits: app.requiredSkillHits,
    requiredTotal: role.requiredSkills.length,
    preferredHits: app.preferredSkillHits,
    preferredTotal: role.preferredSkills.length,
  };
}

/**
 * Project the full Application row to the wire shape. Embeds are optional —
 * pass `'producer'` to embed the talent preview, `'talent'` to embed the
 * role preview, or `'none'` for the bare write response.
 */
export function toApplicationView(
  app: ApplicationWithEmbeds,
  embed: "none" | "talent" | "producer" = "none",
  extras: {
    readonly selectedMedia?: readonly MediaAsset[];
    /** R-16: the calling producer's private note count. Producer embed only. */
    readonly noteCount?: number;
  } = {},
): ApplicationView {
  return {
    id: app.id,
    roleId: app.roleId,
    talentId: app.talentId,
    status: app.status,
    note: app.note ?? null,
    selectedMediaIds: [...app.selectedMediaIds],
    createdAt: app.createdAt.toISOString(),
    updatedAt: app.updatedAt.toISOString(),
    talent: embed === "producer" ? toTalentPreview(app.talent) : null,
    role: embed === "talent" ? toRolePreview(app.role) : null,
    activeBookingId: app.bookings?.[0]?.id ?? null,
    activeBookingStatus: app.bookings?.[0]?.status ?? null,
    // Self-tape removed: a constant for builds that still read it.
    hasTape: false,
    // Update 5: an erased talent's kept application has no skill counts.
    skillMatch:
      embed === "producer" && !app.talent.user?.erasedAt
        ? toSkillMatch(app, app.role)
        : null,
    selectedMedia: extras.selectedMedia
      ? orderBySelection(app.selectedMediaIds, extras.selectedMedia).map(
          toMediaAssetView,
        )
      : null,
    producerSeenAt: app.producerSeenAt?.toISOString() ?? null,
    threadId: app.thread?.id ?? null,
    // R-16: the key exists only on the producer's own reads. A talent view
    // must not even carry `noteCount: null`.
    ...(embed === "producer" && extras.noteCount !== undefined
      ? { noteCount: extras.noteCount }
      : {}),
  };
}

/** The talent chose an order when attaching; keep it. */
function orderBySelection(
  ids: readonly string[],
  media: readonly MediaAsset[],
): MediaAsset[] {
  const byId = new Map(media.map((m) => [m.id, m]));
  return ids.flatMap((id) => {
    const asset = byId.get(id);
    return asset ? [asset] : [];
  });
}
