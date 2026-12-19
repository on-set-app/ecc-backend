import {
  producerRequirementOf,
  PRODUCER_REQUIRED_KINDS,
  PRODUCER_VERIFICATION_RENEWAL_WINDOW_DAYS,
  PRODUCER_VERIFICATION_SET_WINDOW_DAYS,
  PRODUCER_VERIFICATION_VALID_MONTHS,
  ProducerVerificationStates,
  type ProducerEntityType,
  type ProducerVerificationState,
  type ProducerVerificationSummary,
  type VerificationKind,
  type VerificationStatus,
} from "@shared";

// =============================================================================
// Producer business verification — the rules, as pure functions (round 4
// set 2). ProducerVerificationService loads rows and applies the outcome;
// everything that decides lives here so it can be tested without a database.
// -----------------------------------------------------------------------------
// Vocabulary:
//   requirement   one inner list of PRODUCER_REQUIRED_KINDS[entityType]; any
//                 kind in it satisfies it. Since 2026-12-17 (owner) there is
//                 one, the national ID: a company's REPRESENTATIVE_ID, an
//                 individual's NATIONAL_ID.
//   cycle         one approval: verifiedAt (start) .. verificationExpiresAt
//   fresh         an APPROVED row filed after the cycle start (any APPROVED row
//                 when the producer was never approved).
//   recent        an APPROVED row decided in the last 90 days
//                 (PRODUCER_VERIFICATION_SET_WINDOW_DAYS).
//   counting      fresh AND recent. Only counting rows grant or renew, so a
//                 renewal is a full new set, and a set is filed together: an
//                 approval left waiting 90 days for the rest stops counting.
//   standing      an APPROVED row the live approval rests on: filed up to the
//                 cycle start, while the badge is live and renewal not yet
//                 open (from 30 days before the end the old cycle's documents
//                 are on their way out).
//   current       counting or standing: the requirement is met, and filing
//                 that document again is refused.
//   stale         an APPROVED required row decided more than 90 days ago
//                 that no running cycle rests on; the cron marks it EXPIRED
//                 (staleApprovalSince).
// Legacy kinds (FILM_SYNDICATE, PORTFOLIO_URL, REFERENCE) are in no
// requirement, so they never count; optional kinds (PRODUCER_OPTIONAL_KINDS:
// a company's registry, tax card, licence and agency credentials, an
// individual's passport) never count either, and never go stale.
// =============================================================================

const MS_PER_DAY = 86_400_000;

export interface PolicyProfile {
  readonly entityType: ProducerEntityType;
  readonly verified: boolean;
  readonly verifiedAt: Date | null;
  readonly verificationExpiresAt: Date | null;
  /** The entityType the current (or last) approval was granted for. */
  readonly verifiedEntityType: ProducerEntityType | null;
}

export interface PolicyRow {
  readonly id: string;
  readonly kind: string;
  readonly status: VerificationStatus;
  readonly createdAt: Date;
  /** When it was decided; null on rows written without one (then createdAt). */
  readonly reviewedAt: Date | null;
}

/**
 * `date` + `months` in UTC, clamped to the month's last day — the same answer
 * as Postgres' `+ interval '12 months'` (29 Feb + 12 months = 28 Feb).
 */
export function addMonthsUtc(date: Date, months: number): Date {
  const out = new Date(date.getTime());
  const day = out.getUTCDate();
  out.setUTCDate(1);
  out.setUTCMonth(out.getUTCMonth() + months);
  const lastDay = new Date(
    Date.UTC(out.getUTCFullYear(), out.getUTCMonth() + 1, 0),
  ).getUTCDate();
  out.setUTCDate(Math.min(day, lastDay));
  return out;
}

/** End of an approval granted at `grantedAt`. */
export function approvalEndFor(grantedAt: Date): Date {
  return addMonthsUtc(grantedAt, PRODUCER_VERIFICATION_VALID_MONTHS);
}

/**
 * Is the badge live right now? Computed from `now`, never from the cron:
 * between the end of an approval and the next sweep the producer is already
 * not approved. A verified row with no end date counts as live: the previous
 * revision writes those during the rollout, until the cron dates them
 * (ProducerVerificationService.normaliseUndatedApprovals).
 */
export function isApprovalLive(profile: PolicyProfile, now: Date): boolean {
  if (!profile.verified) return false;
  return (
    profile.verificationExpiresAt === null ||
    profile.verificationExpiresAt.getTime() > now.getTime()
  );
}

/** From 30 days before the end of the approval (and after it), renewal is open. */
export function isRenewalOpen(profile: PolicyProfile, now: Date): boolean {
  if (!profile.verificationExpiresAt) return false;
  const opensAt =
    profile.verificationExpiresAt.getTime() -
    PRODUCER_VERIFICATION_RENEWAL_WINDOW_DAYS * MS_PER_DAY;
  return now.getTime() >= opensAt;
}

/** When renewal opens, or null if the producer has no approval to renew. */
export function renewalOpensAt(profile: PolicyProfile): Date | null {
  if (!profile.verificationExpiresAt) return null;
  return new Date(
    profile.verificationExpiresAt.getTime() -
      PRODUCER_VERIFICATION_RENEWAL_WINDOW_DAYS * MS_PER_DAY,
  );
}

export function isFreshApproval(
  row: PolicyRow,
  profile: PolicyProfile,
): boolean {
  if (row.status !== "APPROVED") return false;
  return (
    profile.verifiedAt === null ||
    row.createdAt.getTime() > profile.verifiedAt.getTime()
  );
}

/** Decided within the last PRODUCER_VERIFICATION_SET_WINDOW_DAYS. */
export function isRecentApproval(row: PolicyRow, now: Date): boolean {
  if (row.status !== "APPROVED") return false;
  const decidedAt = row.reviewedAt ?? row.createdAt;
  return (
    decidedAt.getTime() >=
    now.getTime() - PRODUCER_VERIFICATION_SET_WINDOW_DAYS * MS_PER_DAY
  );
}

/** Counts toward a grant or a renewal: fresh and recent. */
export function countsTowardGrant(
  row: PolicyRow,
  profile: PolicyProfile,
  now: Date,
): boolean {
  return isFreshApproval(row, profile) && isRecentApproval(row, now);
}

/**
 * Part of the live approval: filed up to the cycle start (the case it was
 * granted on, however long ago), while the badge is live and renewal is not
 * open yet.
 */
export function isStandingApproval(
  row: PolicyRow,
  profile: PolicyProfile,
  now: Date,
): boolean {
  return (
    row.status === "APPROVED" &&
    isApprovalLive(profile, now) &&
    !isRenewalOpen(profile, now) &&
    !isFreshApproval(row, profile)
  );
}

/** The requirement is met by this row: it counts, or it stands. */
export function isCurrentApproval(
  row: PolicyRow,
  profile: PolicyProfile,
  now: Date,
): boolean {
  return (
    countsTowardGrant(row, profile, now) ||
    isStandingApproval(row, profile, now)
  );
}

export type RequirementStatus =
  | "MET"
  | "PENDING"
  | "REJECTED"
  | "EXPIRED"
  | "MISSING";

function rowsFor(
  kinds: readonly string[],
  rows: readonly PolicyRow[],
): PolicyRow[] {
  return rows.filter((row) => kinds.includes(row.kind));
}

function latestOf(rows: readonly PolicyRow[]): PolicyRow | undefined {
  let latest: PolicyRow | undefined;
  for (const row of rows) {
    if (
      !latest ||
      row.createdAt.getTime() > latest.createdAt.getTime() ||
      (row.createdAt.getTime() === latest.createdAt.getTime() &&
        row.id > latest.id)
    ) {
      latest = row;
    }
  }
  return latest;
}

/**
 * One requirement's status. A current approval satisfies it outright (a
 * later duplicate that was rejected does not un-approve it). Otherwise its
 * latest row decides; an APPROVED row that is no longer current reads as
 * EXPIRED — it belonged to a cycle that is over, or it waited too long for
 * the rest of the set.
 */
export function requirementStatus(
  kinds: readonly string[],
  rows: readonly PolicyRow[],
  profile: PolicyProfile,
  now: Date,
): RequirementStatus {
  const own = rowsFor(kinds, rows);
  if (own.some((row) => isCurrentApproval(row, profile, now))) return "MET";
  const latest = latestOf(own);
  if (!latest) return "MISSING";
  if (latest.status === "APPROVED") return "EXPIRED";
  return latest.status;
}

const UNMET: ReadonlySet<RequirementStatus> = new Set([
  "MISSING",
  "REJECTED",
  "EXPIRED",
]);

/** Has the approval reached its end? (Lapsed — not merely revoked.) */
export function hasApprovalEnded(profile: PolicyProfile, now: Date): boolean {
  return (
    profile.verifiedAt !== null &&
    profile.verificationExpiresAt !== null &&
    profile.verificationExpiresAt.getTime() <= now.getTime()
  );
}

/**
 * An APPROVED required document that no longer counts toward anything, and
 * when it stopped: decided more than 90 days ago (so it cannot count toward
 * a grant), and not one an approval rests on — a row filed up to the start
 * of a cycle that has not reached its end stays approved (the live
 * approval, or one an entityType change took away and a change back may
 * restore; and every row while an approval the previous revision granted
 * is still undated). A row filed after the start (or before any approval)
 * stopped counting 90 days after its decision; a row of a cycle that has
 * ended, at the end. Null for every other row. The expiry cron marks these
 * EXPIRED, so the producer's list agrees with the summary.
 */
export function staleApprovalSince(
  row: PolicyRow,
  profile: PolicyProfile,
  now: Date,
): Date | null {
  if (row.status !== "APPROVED" || isRecentApproval(row, now)) return null;
  const kind = row.kind as VerificationKind;
  if (producerRequirementOf(profile.entityType, kind) === undefined) {
    return null;
  }
  const decidedAt = row.reviewedAt ?? row.createdAt;
  const windowEnd = new Date(
    decidedAt.getTime() + PRODUCER_VERIFICATION_SET_WINDOW_DAYS * MS_PER_DAY,
  );
  if (profile.verifiedAt === null) return profile.verified ? null : windowEnd;
  if (row.createdAt.getTime() > profile.verifiedAt.getTime()) return windowEnd;
  return hasApprovalEnded(profile, now) ? profile.verificationExpiresAt : null;
}

/**
 * GET /v1/verifications/me/summary, computed live from `now`.
 *
 *   APPROVED   the badge is live. missingKinds is empty, except inside the
 *              30-day renewal window, where it lists the requirements with
 *              nothing filed (or only a rejection) for the next cycle — the
 *              app's "renew" prompt.
 *   otherwise  from the requirements of the current entityType: REJECTED,
 *              then EXPIRED (only once the approval has reached its end) or
 *              NOT_SUBMITTED, then PENDING. After a revoke (entityType
 *              change) the end is still ahead, so the state is the new
 *              type's REJECTED / PENDING / NOT_SUBMITTED, with no dates.
 */
export function summarize(
  profile: PolicyProfile,
  rows: readonly PolicyRow[],
  now: Date,
): ProducerVerificationSummary {
  const requirements = PRODUCER_REQUIRED_KINDS[profile.entityType];
  const statuses = requirements.map((kinds) => ({
    kinds,
    status: requirementStatus(kinds, rows, profile, now),
  }));
  const missingKinds = statuses
    .filter((s) => UNMET.has(s.status))
    .flatMap((s) => [...s.kinds] as VerificationKind[]);

  if (isApprovalLive(profile, now)) {
    // Never APPROVED without dates: an approval the previous revision
    // granted (no dates yet) reads as approved from now until the cron
    // dates it.
    const approvedAt = profile.verifiedAt ?? now;
    const expiresAt =
      profile.verificationExpiresAt ?? approvalEndFor(approvedAt);
    return {
      state: ProducerVerificationStates.Approved,
      approvedAt: approvedAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
      missingKinds: isRenewalOpen(profile, now) ? missingKinds : [],
    };
  }

  let state: ProducerVerificationState;
  if (statuses.some((s) => s.status === "REJECTED")) {
    state = ProducerVerificationStates.Rejected;
  } else if (
    statuses.some((s) => s.status === "MISSING" || s.status === "EXPIRED")
  ) {
    state = hasApprovalEnded(profile, now)
      ? ProducerVerificationStates.Expired
      : ProducerVerificationStates.NotSubmitted;
  } else {
    state = ProducerVerificationStates.Pending;
  }

  const showDates = state === ProducerVerificationStates.Expired;
  return {
    state,
    approvedAt: showDates ? (profile.verifiedAt?.toISOString() ?? null) : null,
    expiresAt: showDates
      ? (profile.verificationExpiresAt?.toISOString() ?? null)
      : null,
    missingKinds,
  };
}

/**
 * After an admin approves a producer's row that did not grant or renew the
 * badge: is the notice the "partly approved" one? Yes while the producer is
 * not approved, and also while approved if the row is a required document —
 * a renewal (or an early filing toward one) that is not complete yet, where
 * "your account now shows as verified" would claim it is. While approved
 * the notice uses its renewal wording (VerificationDecidedPayload.renewal).
 */
export function isPartialApproval(
  profile: PolicyProfile,
  kind: VerificationKind,
  now: Date,
): boolean {
  return (
    !isApprovalLive(profile, now) ||
    producerRequirementOf(profile.entityType, kind) !== undefined
  );
}

/** Why the bookkeeping runs. Only an entityType change may take the badge away. */
export type RecomputeReason = "DECISION" | "ENTITY_TYPE_CHANGED";

export type RecomputeOutcome =
  /** Grant or renew: every requirement has a counting approval (`caseRowIds`). */
  | { readonly action: "GRANT"; readonly caseRowIds: readonly string[] }
  /** entityType change back to a type the running approval covers. */
  | { readonly action: "RESTORE" }
  /** entityType change to a type the live approval does not cover. */
  | { readonly action: "REVOKE" }
  | { readonly action: "NONE" };

/**
 * Does the current approval cover the profile's entityType? The type it was
 * granted (or backfilled) for, always — that is what was checked, owner Q7
 * included. Another type only if every one of its requirements has an
 * approval decided in the last 90 days.
 */
export function coversEntityType(
  profile: PolicyProfile,
  rows: readonly PolicyRow[],
  now: Date,
): boolean {
  if (profile.verifiedEntityType === profile.entityType) return true;
  return PRODUCER_REQUIRED_KINDS[profile.entityType].every((kinds) =>
    rowsFor(kinds, rows).some((row) => isRecentApproval(row, now)),
  );
}

/**
 * What the producer's approval bookkeeping should do after a decision or an
 * entityType change. Grants (or renews) on a counting row for every
 * requirement. Never revokes on a decision: a producer approved under the
 * old rules (owner Q7) keeps the badge until it expires, whatever is
 * approved or rejected in the meantime. On an entityType change, revokes
 * only a live approval that does not cover the new type
 * (coversEntityType), and restores one that covers it again while it still
 * runs. Expiry itself is the cron's job.
 */
export function decideRecompute(
  profile: PolicyProfile,
  rows: readonly PolicyRow[],
  now: Date,
  reason: RecomputeReason,
): RecomputeOutcome {
  const requirements = PRODUCER_REQUIRED_KINDS[profile.entityType];

  const caseRows = requirements.map((kinds) =>
    latestOf(
      rowsFor(kinds, rows).filter((r) => countsTowardGrant(r, profile, now)),
    ),
  );
  if (caseRows.every((row): row is PolicyRow => row !== undefined)) {
    return { action: "GRANT", caseRowIds: caseRows.map((row) => row.id) };
  }

  if (reason !== "ENTITY_TYPE_CHANGED") return { action: "NONE" };

  const covered = coversEntityType(profile, rows, now);
  // An approval that has already ended is the expiry cron's to close.
  if (isApprovalLive(profile, now) && !covered) return { action: "REVOKE" };
  const cycleRunning =
    profile.verifiedAt !== null &&
    profile.verificationExpiresAt !== null &&
    profile.verificationExpiresAt.getTime() > now.getTime();
  if (!profile.verified && covered && cycleRunning) {
    return { action: "RESTORE" };
  }
  return { action: "NONE" };
}

/** Whole days until `end`, rounded up (a reminder 29.5 days out says 30). */
export function daysUntil(end: Date, now: Date): number {
  return Math.max(0, Math.ceil((end.getTime() - now.getTime()) / MS_PER_DAY));
}
