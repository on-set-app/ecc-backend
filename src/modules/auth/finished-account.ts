import type { Prisma, User } from "@prisma/client";

// =============================================================================
// Round 4 (A1) — what a FINISHED account is.
// -----------------------------------------------------------------------------
// The user row is created by the first verify that carries a signup block:
// role TALENT by default, roleConfirmedAt NULL, no profile. The app then
// confirms the role (POST /auth/role) and creates the profile
// (POST /talents/me or /producers/me). Anyone can stop after any step, so a
// row on its own does not mean an account exists.
//
// A row is a finished account when ALL of these hold:
//   * it is not deleted (deletedAt NULL) — a locked account keeps
//     ACCOUNT_LOCKED;
//   * its role is TALENT or PRODUCER — an admin keeps ADMIN_AUTH_REQUIRED;
//   * it has a live (deletedAt NULL) profile OF THAT ROLE: a talentProfile
//     for TALENT, a producerProfile for PRODUCER.
//
// roleConfirmedAt is deliberately NOT required. A profile can only be made
// under that role's token, so the profile is the stronger signal, and real
// rows have one without the stamp (accounts from before the column, the dev
// and E2E seed producers). A confirmed role with no profile is an abandoned
// onboarding and counts as unfinished.
//
// Signup on a finished account answers 409 ACCOUNT_EXISTS { role }; any
// other existing row still signs up as before.
//
// Round 4 set 2 — an address "has an account" (accountExists) when it is a
// finished account OR a live admin. That one answer drives, so they always
// agree:
//   * POST /auth/email/status `exists`;
//   * the code email's copy (sign-in vs "create your account");
//   * verify without a signup block: an address with no account answers
//     SIGNUP_REQUIRED and keeps the code — a half-made row included, which
//     then completes sign-up with the signup block. A deleted (locked) row
//     is neither: it keeps ACCOUNT_LOCKED.
// =============================================================================

export type FinishedAccountRole = "TALENT" | "PRODUCER";

/** Load with the user so the check costs no second query. */
export const FINISHED_ACCOUNT_INCLUDE = {
  talentProfile: { select: { deletedAt: true } },
  producerProfile: { select: { deletedAt: true } },
} as const satisfies Prisma.UserInclude;

/** As a select, for lookups that need nothing else from the row. */
export const FINISHED_ACCOUNT_SELECT = {
  role: true,
  deletedAt: true,
  ...FINISHED_ACCOUNT_INCLUDE,
} as const satisfies Prisma.UserSelect;

interface ProfileState {
  readonly deletedAt: Date | null;
}

export interface FinishedAccountCandidate {
  readonly role: User["role"];
  readonly deletedAt: Date | null;
  readonly talentProfile?: ProfileState | null;
  readonly producerProfile?: ProfileState | null;
}

/** The finished account's role, or null when the row is not one. */
export function finishedAccountRole(
  user: FinishedAccountCandidate,
): FinishedAccountRole | null {
  if (user.deletedAt !== null) return null;
  if (user.role === "TALENT" && isLive(user.talentProfile)) return "TALENT";
  if (user.role === "PRODUCER" && isLive(user.producerProfile)) {
    return "PRODUCER";
  }
  return null;
}

/**
 * The address has an account someone signs IN to: a finished account or a
 * live admin (who is then sent to the back office). False for no row, a
 * half-made row and a deleted (locked) account.
 */
export function accountExists(user: FinishedAccountCandidate | null): boolean {
  if (!user || user.deletedAt !== null) return false;
  return user.role === "ADMIN" || finishedAccountRole(user) !== null;
}

/** A profile exists and is not soft-deleted (missing → undefined !== null). */
function isLive(profile: ProfileState | null | undefined): boolean {
  return profile?.deletedAt === null;
}
