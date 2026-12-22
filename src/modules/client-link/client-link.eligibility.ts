import type {
  ApplicationStatus,
  LocationPrecision,
  ProfileVisibility,
} from "@prisma/client";

import {
  ClientLinkStatuses,
  TALENT_MIN_AGE_YEARS,
  type ClientLinkStatus,
} from "@shared";

import { ageFrom } from "../application/application.mapper";
import { isListedFor, isVerifiedProducer } from "../talent/helpers/visibility";
import type { PolicyProfile } from "../verification/producer-verification.policy";

// =============================================================================
// Who and what a client link may show — pure rules (ON-SET 2, Decision 5).
// -----------------------------------------------------------------------------
// Re-evaluated on every request from live rows. The talent shapes below are
// deliberately narrow: the repository SELECTS only these columns, so contact
// details (email, phone, socials, website, guardian phone, address) and the
// date of birth's exact value never even reach the renderer.
// =============================================================================

export interface EntryTalentRow {
  readonly id: string;
  readonly displayName: string;
  readonly stageName: string | null;
  readonly dob: Date;
  readonly hideAge: boolean;
  readonly city: string;
  readonly governorate: string;
  readonly locationPrecision: LocationPrecision;
  readonly heightCm: number | null;
  readonly isMinor: boolean;
  readonly visibility: ProfileVisibility;
  readonly hiddenAt: Date | null;
  readonly deletedAt: Date | null;
  readonly blockedProducers: readonly string[];
  readonly user: {
    readonly deletedAt: Date | null;
    readonly suspendedAt: Date | null;
  };
}

export interface EntryApplicationRow {
  readonly id: string;
  readonly status: ApplicationStatus;
  readonly selectedMediaIds: readonly string[];
  readonly talent: EntryTalentRow;
}

/**
 * UX phase B3a: whose page it is. A client link is the producer's share of
 * their applicants, so a talent shows on it only where the talent is listed
 * for that producer (helpers/visibility.ts): a VERIFIED_PRODUCERS talent
 * only while the producer's verification is live.
 * UX phase B6: a link a team member made is their share too, so the rule
 * covers both producers (`linkProducerIds`): a block of either hides the
 * talent, and a VERIFIED_PRODUCERS talent shows only while both are
 * verified.
 */
export interface EntryAudience {
  readonly producerIds: readonly string[];
  readonly producerVerified: boolean;
}

/** The link fields `entryAudience` reads (UX phase B3a, B6). */
export interface LinkAudience extends LinkProducers {
  readonly project: {
    readonly producerId: string;
    readonly producer: PolicyProfile;
  };
  readonly owner: {
    readonly producerProfile: (PolicyProfile & { readonly id: string }) | null;
  };
}

export function entryAudience(link: LinkAudience, now: Date): EntryAudience {
  const creator = link.owner.producerProfile;
  const creatorVerified =
    creator === null ||
    creator.id === link.project.producerId ||
    isVerifiedProducer(creator, now);
  return {
    producerIds: linkProducerIds(link),
    producerVerified:
      isVerifiedProducer(link.project.producer, now) && creatorVerified,
  };
}

export interface LinkLifecycle {
  readonly disabledAt: Date | null;
  readonly expiresAt: Date;
}

export interface LinkOwnerState {
  readonly project: {
    readonly deletedAt: Date | null;
    readonly hiddenAt: Date | null;
    readonly producer: {
      readonly deletedAt: Date | null;
      readonly hiddenAt: Date | null;
      readonly user: {
        readonly deletedAt: Date | null;
        readonly suspendedAt: Date | null;
      };
    };
  };
}

/** The producer-facing status: OFF beats EXPIRED (it was a choice). */
export function linkStatus(
  link: LinkLifecycle,
  now: Date = new Date(),
): ClientLinkStatus {
  if (link.disabledAt) return ClientLinkStatuses.Off;
  if (link.expiresAt.getTime() <= now.getTime())
    return ClientLinkStatuses.Expired;
  return ClientLinkStatuses.Active;
}

/**
 * Whether the public page may show anything at all. Beyond ACTIVE, the
 * project and the producer account must still be standing: a deleted or
 * moderated project, or a deleted, hidden or suspended producer, reads as
 * an expired link, never as data.
 */
export function isLinkOpen(
  link: LinkLifecycle & LinkOwnerState,
  now: Date = new Date(),
): boolean {
  if (linkStatus(link, now) !== ClientLinkStatuses.Active) return false;
  const { project } = link;
  const { producer } = project;
  return (
    !project.deletedAt &&
    !project.hiddenAt &&
    !producer.deletedAt &&
    !producer.hiddenAt &&
    !producer.user.deletedAt &&
    !producer.user.suspendedAt
  );
}

/**
 * UX phase B6: the link fields that say whose block hides a talent from it.
 */
export interface LinkProducers {
  readonly project: { readonly producerId: string };
  readonly owner: { readonly producerProfile: { readonly id: string } | null };
}

/**
 * UX phase B6: the producer profiles a talent's block hides them from a link
 * for: the project's, and that of the team member who made the link. Read
 * live, so a block made after the link was created counts too.
 */
export function linkProducerIds(link: LinkProducers): string[] {
  const creator = link.owner.producerProfile?.id;
  return creator && creator !== link.project.producerId
    ? [link.project.producerId, creator]
    : [link.project.producerId];
}

/**
 * Whether one person may appear on the client page right now. An entry drops
 * out silently when the application is withdrawn; the talent's account is
 * deleted, suspended or moderated; the talent blocked one of the link's
 * producers (`EntryAudience.producerIds`); the talent is not listed for them
 * (UX phase B3a: HIDDEN, the legacy APPLICATIONS_ONLY, or VERIFIED_PRODUCERS
 * while they are not verified); or the talent is a minor (a public,
 * unauthenticated page is no place for a child's photos, whatever the role).
 */
export function isEntryVisible(
  application: EntryApplicationRow,
  audience: EntryAudience,
): boolean {
  const { talent } = application;
  return (
    application.status !== "WITHDRAWN" &&
    !talent.deletedAt &&
    !talent.hiddenAt &&
    !talent.user.deletedAt &&
    !talent.user.suspendedAt &&
    !isUnderage(talent) &&
    // UX phase B3a: listed for this producer (helpers/visibility.ts).
    isListedFor(talent.visibility, audience.producerVerified) &&
    // UX phase B6: blocked none of the link's producers.
    !audience.producerIds.some((id) => talent.blockedProducers.includes(id))
  );
}

/**
 * A minor by flag OR by date of birth. The flag is set at signup; the DOB is
 * the truth if the two ever disagree (an edited DOB, a legacy row).
 */
export function isUnderage(
  talent: Pick<EntryTalentRow, "isMinor" | "dob">,
): boolean {
  if (talent.isMinor) return true;
  const age = ageFrom(talent.dob);
  return age === null || age < TALENT_MIN_AGE_YEARS;
}

/**
 * A storage key inside this talent's own media prefix (`talent/<id>/…`, the
 * shape MediaService mints), with no empty, `.` or `..`
 * segment. Anything else is never signed onto the page.
 */
export function isTalentMediaKey(key: string, talentId: string): boolean {
  const prefix = `talent/${talentId}/`;
  if (!talentId || !key.startsWith(prefix)) return false;
  const rest = key.slice(prefix.length).split("/");
  return rest.every((s) => s.length > 0 && s !== "." && s !== "..");
}

/** Stage name when the talent set one, else the display name. */
export function publicTalentName(
  talent: Pick<EntryTalentRow, "displayName" | "stageName">,
): string {
  const stage = talent.stageName?.trim();
  return stage ? stage : talent.displayName;
}

/** Age in whole years, never the date; null when the talent hides it. */
export function publicAge(
  talent: Pick<EntryTalentRow, "dob" | "hideAge">,
): number | null {
  return talent.hideAge ? null : ageFrom(talent.dob);
}

/** City, or only the governorate when that is all the talent shares. */
export function publicLocation(
  talent: Pick<EntryTalentRow, "city" | "governorate" | "locationPrecision">,
): string {
  return talent.locationPrecision === "GOVERNORATE"
    ? talent.governorate
    : talent.city;
}

/**
 * The object key behind a stored public media URL (MediaAsset.url is
 * `publicUrlFor(key)`), or null when the URL is not ours, in which case the
 * photo is skipped rather than forwarded.
 */
export function mediaKeyFromPublicUrl(
  url: string,
  publicBase: string,
): string | null {
  if (!publicBase || !url.startsWith(publicBase)) return null;
  const raw = url.slice(publicBase.length);
  let key: string;
  try {
    key = decodeURIComponent(raw);
  } catch {
    return null;
  }
  return key.length > 0 && !key.includes("..") ? key : null;
}

/** Only http(s) URLs are ever written into the page. */
export function isSafeMediaUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

/** Distinct origins of the given URLs, for the page's img-src. */
export function originsOf(urls: readonly string[]): string[] {
  const origins = new Set<string>();
  for (const url of urls) {
    try {
      origins.add(new URL(url).origin);
    } catch {
      // not a URL: never rendered either (isSafeMediaUrl)
    }
  }
  return [...origins].sort();
}
