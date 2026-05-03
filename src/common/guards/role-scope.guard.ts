import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';

import { Roles } from '@shared';

import { ROLE_SCOPE_KEY, type RoleScope } from '../decorators/role-scope.decorator';
import { ForbiddenError } from '../errors/app-error';

const SCOPE_ENFORCEMENT_ENABLED = process.env.ROLE_SCOPE_ENFORCEMENT === 'strict';

@Injectable()
export class RoleScopeGuard implements CanActivate {
  private readonly logger = new Logger(RoleScopeGuard.name);

  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const scope = this.reflector.getAllAndOverride<RoleScope | undefined>(ROLE_SCOPE_KEY, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);

    if (!scope) {
      if (SCOPE_ENFORCEMENT_ENABLED) {
        const handlerName = ctx.getHandler().name;
        const className = ctx.getClass().name;
        this.logger.warn(
          `Missing @RoleScope on ${className}.${handlerName} — allowed in passthrough mode`,
        );
      }
      return true;
    }

    if (scope === 'PUBLIC' || scope === 'AUTH') return true;

    const req = ctx.switchToHttp().getRequest<Request>();
    const user = req.user;
    if (!user) return true;

    const allowed = this.matches(scope, user.role);
    if (!allowed) {
      if (SCOPE_ENFORCEMENT_ENABLED) {
        throw new ForbiddenError('Scope violation', `Scope ${scope} not allowed for ${user.role}`, {
          scope,
          role: user.role,
        });
      }
      this.logger.warn(
        `[passthrough] scope=${scope} role=${user.role} would be blocked in strict mode`,
      );
    }
    return true;
  }

  private matches(scope: RoleScope, role: string): boolean {
    if (scope === 'ADMIN') return role === Roles.ADMIN;
    if (scope === 'TALENT') return role === Roles.TALENT || role === Roles.ADMIN;
    if (scope === 'PRODUCER') return role === Roles.PRODUCER || role === Roles.ADMIN;
    return true;
  }
}
