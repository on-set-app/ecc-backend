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
// =============================================================================

export type FinishedAccountRole = "TALENT" | "PRODUCER";

/** Load with the user so the check costs no second query. */
export const FINISHED_ACCOUNT_INCLUDE = {
  talentProfile: { select: { deletedAt: true } },
  producerProfile: { select: { deletedAt: true } },
} as const satisfies Prisma.UserInclude;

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

/** A profile exists and is not soft-deleted (missing → undefined !== null). */
function isLive(profile: ProfileState | null | undefined): boolean {
  return profile?.deletedAt === null;
}
