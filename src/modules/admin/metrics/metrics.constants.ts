import {
  ApplicationStatuses,
  BookingStatuses,
  ProjectStatuses,
  Roles,
  type PayStatus,
  type ReportStatus,
  type VerificationStatus,
} from "@shared";

// Enum values the metrics queries filter on, spelled once. Raw SQL binds
// them as parameters cast to the Postgres enum type (never Prisma.raw).

export const PAY_STATUS_PAID = "PAID" as const satisfies PayStatus;

export const REPORT_STATUS_REVIEWING =
  "REVIEWING" as const satisfies ReportStatus;

/** A report still waiting on the team (the reports queue). */
export const OPEN_REPORT_STATUSES = [
  "OPEN",
  REPORT_STATUS_REVIEWING,
] as const satisfies readonly ReportStatus[];

export const VERIFICATION_PENDING =
  "PENDING" as const satisfies VerificationStatus;

/** Verifications an operator decided (EXPIRED is the system, not a decision). */
export const DECIDED_VERIFICATION_STATUSES = [
  "APPROVED",
  "REJECTED",
] as const satisfies readonly VerificationStatus[];

/** The funnel's "shortlisted" step: shortlisted, or already past it. */
export const SHORTLISTED_APPLICATION_STATUSES = [
  ApplicationStatuses.SHORTLISTED,
  ApplicationStatuses.BOOKED,
] as const;

/** A role is filled by a booking still standing. */
export const FILLED_BOOKING_STATUSES = [
  BookingStatuses.ACCEPTED,
  BookingStatuses.COMPLETED,
] as const;

/** Roles whose accounts count as marketplace signups (never ADMIN). */
export const SIGNUP_ROLES = [Roles.TALENT, Roles.PRODUCER] as const;

export const LIVE_PROJECT_STATUS = ProjectStatuses.PUBLISHED;
export const REVIEW_PROJECT_STATUS = ProjectStatuses.PENDING_REVIEW;
