import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";

import { Roles, type UserRole } from "@shared";

import { IS_PUBLIC_KEY } from "../decorators/public.decorator";
import {
  ROLE_SCOPE_KEY,
  type RoleScope,
} from "../decorators/role-scope.decorator";
import { ForbiddenError } from "../errors/app-error";

import { refuseTypeless } from "./account-type";

// =============================================================================
// RoleScopeGuard — the role boundary every route sits behind.
// -----------------------------------------------------------------------------
// Strict and fail-closed since the 2026-09-11 QA pass: the passthrough mode
// it shipped with let an ADMIN token call every mobile route (it deleted the
// only admin through DELETE /v1/me). Rules:
//   PUBLIC   anyone, authenticated or not
//   AUTH     any signed-in *mobile* role (TALENT | PRODUCER) — never ADMIN,
//            because admins act only through /v1/admin/* and their own door
//   TALENT / PRODUCER / ADMIN   exactly that role
//   (none)   refused — a route without a scope is a bug, not an open door;
//            `auditRoleScopes` also refuses to boot when one exists
// UX phase B1: an account with no type yet is refused TALENT and PRODUCER
// with ACCOUNT_TYPE_REQUIRED (account-type.ts); AUTH routes stay open to it.
// @Roles() (RolesGuard) narrows further inside a scope, e.g. a PRODUCER-only
// method on an AUTH controller.
// =============================================================================

const MOBILE_ROLES: ReadonlySet<string> = new Set<UserRole>([
  Roles.TALENT,
  Roles.PRODUCER,
]);

@Injectable()
export class RoleScopeGuard implements CanActivate {
  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const targets = [ctx.getHandler(), ctx.getClass()];
    const isPublic = this.reflector.getAllAndOverride<boolean | undefined>(
      IS_PUBLIC_KEY,
      targets,
    );
    if (isPublic) return true;

    const scope = this.reflector.getAllAndOverride<RoleScope | undefined>(
      ROLE_SCOPE_KEY,
      targets,
    );
    if (!scope) {
      throw new ForbiddenError("Route has no role scope", undefined, {
        scope: null,
      });
    }
    if (scope === "PUBLIC") return true;

    const user = ctx.switchToHttp().getRequest<Request>().user;
    if (!user) {
      throw new ForbiddenError("Not authenticated", undefined, {
        scope,
        role: null,
      });
    }
    refuseTypeless(user, [scope]);
    if (!matches(scope, user.role)) {
      throw new ForbiddenError(
        "Scope violation",
        `Scope ${scope} not allowed for ${user.role}`,
        {
          scope,
          role: user.role,
        },
      );
    }
    return true;
  }
}

function matches(scope: Exclude<RoleScope, "PUBLIC">, role: string): boolean {
  if (scope === "AUTH") return MOBILE_ROLES.has(role);
  return scope === role;
}
