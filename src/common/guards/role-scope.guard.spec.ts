import type { ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";

import { IS_PUBLIC_KEY } from "../decorators/public.decorator";
import {
  ROLE_SCOPE_KEY,
  type RoleScope,
} from "../decorators/role-scope.decorator";
import { ForbiddenError } from "../errors/app-error";
import { AccountTypeRequiredError } from "../errors/domain-errors";

import { RoleScopeGuard } from "./role-scope.guard";

// =============================================================================
// RoleScopeGuard — fail-closed role boundary (Q1.1 of the 2026-09-11 QA pass).
// The QA sweep proved an ADMIN token could call every mobile route, including
// DELETE /v1/me, which soft-deleted the only admin. These specs pin the new
// contract:
//   - a route with no scope is refused, not waved through
//   - AUTH means "any mobile role", never ADMIN
//   - TALENT / PRODUCER / ADMIN scopes match exactly — no admin superuser
// =============================================================================

function mockCtx(
  user: { userId: string; role: string; typePending?: true } | undefined,
): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
    getHandler: () => () => undefined,
    getClass: () => class {},
  } as unknown as ExecutionContext;
}

function makeGuard(
  scope: RoleScope | undefined,
  isPublic = false,
): RoleScopeGuard {
  const reflector = new Reflector();
  jest.spyOn(reflector, "getAllAndOverride").mockImplementation((key) => {
    if (key === ROLE_SCOPE_KEY) return scope;
    if (key === IS_PUBLIC_KEY) return isPublic;
    return undefined;
  });
  return new RoleScopeGuard(reflector);
}

const TALENT = { userId: "t1", role: "TALENT" };
const PRODUCER = { userId: "p1", role: "PRODUCER" };
const ADMIN = { userId: "a1", role: "ADMIN" };

describe("RoleScopeGuard", () => {
  it("lets @Public() routes through regardless of scope", () => {
    expect(makeGuard(undefined, true).canActivate(mockCtx(undefined))).toBe(
      true,
    );
    expect(makeGuard("ADMIN", true).canActivate(mockCtx(undefined))).toBe(true);
  });

  it("refuses a route that declares no scope (fail closed)", () => {
    expect(() => makeGuard(undefined).canActivate(mockCtx(TALENT))).toThrow(
      ForbiddenError,
    );
    expect(() => makeGuard(undefined).canActivate(mockCtx(ADMIN))).toThrow(
      ForbiddenError,
    );
  });

  it("refuses an unauthenticated request on any non-public scope", () => {
    expect(() => makeGuard("AUTH").canActivate(mockCtx(undefined))).toThrow(
      ForbiddenError,
    );
    expect(() =>
      makeGuard("PUBLIC").canActivate(mockCtx(undefined)),
    ).not.toThrow();
  });

  it("AUTH admits both mobile roles and refuses ADMIN", () => {
    const guard = makeGuard("AUTH");
    expect(guard.canActivate(mockCtx(TALENT))).toBe(true);
    expect(guard.canActivate(mockCtx(PRODUCER))).toBe(true);
    expect(() => guard.canActivate(mockCtx(ADMIN))).toThrow(ForbiddenError);
  });

  it("TALENT scope matches exactly", () => {
    const guard = makeGuard("TALENT");
    expect(guard.canActivate(mockCtx(TALENT))).toBe(true);
    expect(() => guard.canActivate(mockCtx(PRODUCER))).toThrow(ForbiddenError);
    expect(() => guard.canActivate(mockCtx(ADMIN))).toThrow(ForbiddenError);
  });

  it("PRODUCER scope matches exactly", () => {
    const guard = makeGuard("PRODUCER");
    expect(guard.canActivate(mockCtx(PRODUCER))).toBe(true);
    expect(() => guard.canActivate(mockCtx(TALENT))).toThrow(ForbiddenError);
    expect(() => guard.canActivate(mockCtx(ADMIN))).toThrow(ForbiddenError);
  });

  it("ADMIN scope refuses mobile roles", () => {
    const guard = makeGuard("ADMIN");
    expect(guard.canActivate(mockCtx(ADMIN))).toBe(true);
    expect(() => guard.canActivate(mockCtx(TALENT))).toThrow(ForbiddenError);
    expect(() => guard.canActivate(mockCtx(PRODUCER))).toThrow(ForbiddenError);
  });

  it("names the scope and the actual role in the error params", () => {
    const err = (() => {
      try {
        makeGuard("TALENT").canActivate(mockCtx(ADMIN));
        return undefined;
      } catch (e) {
        return e as ForbiddenError;
      }
    })();
    expect(err?.params).toEqual({ scope: "TALENT", role: "ADMIN" });
  });

  it("UX phase B1: asks an account with no type yet for its type on TALENT and PRODUCER routes", () => {
    const typeless = { ...TALENT, typePending: true as const };
    for (const scope of ["TALENT", "PRODUCER"] as const) {
      expect(() => makeGuard(scope).canActivate(mockCtx(typeless))).toThrow(
        AccountTypeRequiredError,
      );
    }
    expect(makeGuard("AUTH").canActivate(mockCtx(typeless))).toBe(true);
    expect(makeGuard("PUBLIC").canActivate(mockCtx(typeless))).toBe(true);
    expect(() => makeGuard("ADMIN").canActivate(mockCtx(typeless))).toThrow(
      ForbiddenError,
    );
  });
});
