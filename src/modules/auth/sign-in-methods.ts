import type { AuthProvider } from "@prisma/client";

// =============================================================================
// Round 4: how an account signs in besides a password — used to decide who
// "Forgot password" may send a link to. Never returned by the API: password
// login answers INVALID_CREDENTIALS for an account without a password, so it
// does not tell anyone how (or whether) an address signs in.
// -----------------------------------------------------------------------------
//   * APPLE / GOOGLE — one per linked AuthIdentity provider.
//   * EMAIL_CODE — the account was made and used by email code: it has no
//     linked identity, or it proved its address (emailVerifiedAt) strictly
//     before its first identity was linked. An account created by Apple or
//     Google has emailVerifiedAt equal to (or after) its identity's
//     createdAt, and the takeover guard stamps both at the same moment, so
//     neither counts as EMAIL_CODE.
// The list is sorted (APPLE, GOOGLE, EMAIL_CODE) so the answer is stable.
// =============================================================================

export interface SignInMethodsCandidate {
  readonly emailVerifiedAt: Date | null;
  readonly authIdentities: ReadonlyArray<{
    readonly provider: AuthProvider;
    readonly createdAt: Date;
  }>;
}

export type SignInMethod = AuthProvider | "EMAIL_CODE";

const ORDER: readonly SignInMethod[] = ["APPLE", "GOOGLE", "EMAIL_CODE"];

export function signInMethods(user: SignInMethodsCandidate): SignInMethod[] {
  const methods = new Set<SignInMethod>(
    user.authIdentities.map((identity) => identity.provider),
  );
  const firstLinked = user.authIdentities.reduce<number | null>(
    (first, identity) =>
      first === null
        ? identity.createdAt.getTime()
        : Math.min(first, identity.createdAt.getTime()),
    null,
  );
  if (
    firstLinked === null ||
    (user.emailVerifiedAt !== null &&
      user.emailVerifiedAt.getTime() < firstLinked)
  ) {
    methods.add("EMAIL_CODE");
  }
  return ORDER.filter((method) => methods.has(method));
}

/** Only Apple/Google: "Forgot password" sends such an account nothing. */
export function isSocialOnly(user: SignInMethodsCandidate): boolean {
  return !signInMethods(user).includes("EMAIL_CODE");
}
