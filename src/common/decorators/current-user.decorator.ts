import { createParamDecorator, type ExecutionContext } from "@nestjs/common";
import type { UserRole } from "@shared";
import type { Request } from "express";

export interface AuthUser {
  readonly userId: string;
  readonly role: UserRole;
  /** UX phase B1: the account has no type yet (common/guards/account-type.ts). */
  readonly typePending?: true;
}

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthUser | undefined => {
    const req = ctx.switchToHttp().getRequest<Request>();
    return req.user;
  },
);
