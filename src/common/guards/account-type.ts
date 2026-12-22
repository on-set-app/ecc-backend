import type { AuthUser } from "../decorators/current-user.decorator";
import { AccountTypeRequiredError } from "../errors/domain-errors";

// =============================================================================
// UX phase B1 — an account with no type yet (modules/auth/session-user.ts).
// -----------------------------------------------------------------------------
// Its role is a placeholder (TALENT), so the role checks alone would let it
// through every talent route. RoleScopeGuard and RolesGuard call this first
// for any route that needs a talent or a producer, and the account is told
// to choose its type (POST /v1/auth/account-type) instead of "wrong role".
// =============================================================================

const TYPED_ROLES: ReadonlySet<string> = new Set(["TALENT", "PRODUCER"]);

/** 403 ACCOUNT_TYPE_REQUIRED when a typeless account asks for a typed route. */
export function refuseTypeless(
  user: Pick<AuthUser, "typePending">,
  required: readonly string[],
): void {
  if (!user.typePending) return;
  if (!required.some((role) => TYPED_ROLES.has(role))) return;
  throw new AccountTypeRequiredError(
    "Account type required",
    "Choose whether this account is a talent or a producer first.",
  );
}
