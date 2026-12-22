import { Prisma, type User } from "@prisma/client";

import type { SessionUser } from "@shared";

// =============================================================================
// UX phase B1 — the account state every token answer and GET /v1/me report.
// -----------------------------------------------------------------------------
// Account type. Sign-up may now create an account before its type is chosen
// (POST /v1/auth/account-type), as otp/verify always has: role TALENT as a
// placeholder, roleConfirmedAt NULL, no profile. Such an account is TYPELESS:
//   a mobile role (not ADMIN), no role confirmation, and no live profile of
//   its role.
// The profile clause keeps the accounts finished-account.ts calls finished
// (a profile without the stamp: rows from before the column, seed producers)
// typed, without rewriting their rows. A profile is only ever made under a
// typed token, so a typeless account never has one.
//
// The rule is evaluated in SQL so the token service can read it in the same
// locked statement that stamps the session version (claim `tp`), and the
// guards refuse a typeless token on every route that needs a type without a
// query per request (common/guards/account-type.ts).
//
// Email verification. An account counts as verified when its address is
// proven (emailVerifiedAt) or it never had to prove it
// (emailVerificationRequired is set only by a password sign-up since codes
// exist), so no old row needs an invented timestamp.
// =============================================================================

/** True when the User row aliased `u` has no account type yet. */
export const TYPE_PENDING_SQL = Prisma.sql`(
  u."role" <> 'ADMIN'
  AND u."roleConfirmedAt" IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM "TalentProfile" talent
    WHERE u."role" = 'TALENT' AND talent."userId" = u."id" AND talent."deletedAt" IS NULL
  )
  AND NOT EXISTS (
    SELECT 1 FROM "ProducerProfile" producer
    WHERE u."role" = 'PRODUCER' AND producer."userId" = u."id" AND producer."deletedAt" IS NULL
  )
)`;

type Db = Pick<Prisma.TransactionClient, "$queryRaw">;

/** Whether the account has no type yet; false for an unknown id. */
export async function readTypePending(
  db: Db,
  userId: string,
): Promise<boolean> {
  const rows = await db.$queryRaw<Array<{ typePending: boolean }>>`
    SELECT ${TYPE_PENDING_SQL} AS "typePending" FROM "User" u
    WHERE u."id" = ${userId}`;
  return rows[0]?.typePending ?? false;
}

export function isEmailVerified(
  user: Pick<User, "emailVerifiedAt" | "emailVerificationRequired">,
): boolean {
  return user.emailVerifiedAt !== null || !user.emailVerificationRequired;
}

/**
 * TokenPair.user, for every mobile token response, and GET /v1/me: always
 * from the user row as read from the database, so a PATCH /v1/me name shows
 * on the next refresh. `email` is the address as stored (trimmed,
 * lower-cased), null for a phone-only account. `roleConfirmed` is false
 * exactly when the account has no type yet (`typePending`, read with the
 * row: the token service returns it with every pair). UX phase B4: `plan`
 * and `planChangedAt` (null until the first change). `guardian` (UX phase
 * B7) is present, true, only on a guardian account while GUARDIAN_MINORS is
 * on (`guardianMinors`); off, the answer is as before.
 */
export function toTokenUser(
  user: User,
  typePending: boolean,
  guardianMinors: boolean,
): SessionUser {
  return {
    id: user.id,
    role: user.role,
    roleConfirmed: !typePending,
    locale: user.locale,
    fullName: user.fullName,
    email: user.email,
    emailVerified: isEmailVerified(user),
    // UX phase B4: the plan and when it last changed (null until then).
    plan: user.plan,
    planChangedAt: user.planChangedAt?.toISOString() ?? null,
    ...(guardianMinors && isGuardianAccount(user)
      ? { guardian: true as const }
      : {}),
  };
}

/**
 * UX phase B7: a guardian account (B1 type GUARDIAN) is stored as a TALENT
 * account of type KID_TALENT; its one talent profile is the child's.
 */
export function isGuardianAccount(
  user: Pick<User, "role" | "accountType">,
): boolean {
  return user.role === "TALENT" && user.accountType === "KID_TALENT";
}
