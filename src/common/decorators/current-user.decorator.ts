import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { UserRole } from '@shared';
import type { Request } from 'express';

export interface AuthUser {
  readonly userId: string;
  readonly role: UserRole;
}

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthUser | undefined => {
    const req = ctx.switchToHttp().getRequest<Request>();
    return req.user;
  },
);
