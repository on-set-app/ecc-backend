import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { UserRole } from "@shared";
import type { Request } from "express";

import { ForbiddenError } from "../errors/app-error";
import { ROLES_KEY } from "../decorators/roles.decorator";

import { refuseTypeless } from "./account-type";

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(@Inject(Reflector) private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<UserRole[] | undefined>(
      ROLES_KEY,
      [ctx.getHandler(), ctx.getClass()],
    );
    if (!required || required.length === 0) return true;

    const req = ctx.switchToHttp().getRequest<Request>();
    const user = req.user;
    if (!user) {
      throw new ForbiddenError("Not authenticated");
    }
    refuseTypeless(user, required);
    if (!required.includes(user.role)) {
      throw new ForbiddenError(
        "Insufficient role",
        `Required one of ${required.join(", ")}`,
        {
          required,
          actual: user.role,
        },
      );
    }
    return true;
  }
}
