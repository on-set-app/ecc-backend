import { createParamDecorator, type ExecutionContext } from "@nestjs/common";
import type { Request } from "express";

import type { AuditRequestContext } from "../../infra/audit/audit.service";

/**
 * Caller context for AuditService.log — who acted from where. Extracted as a
 * decorator so every audited admin endpoint captures it the same way.
 */
export const AuditCtx = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuditRequestContext => {
    const req = ctx.switchToHttp().getRequest<Request>();
    return {
      ip: req.ip,
      userAgent: req.header("user-agent") ?? undefined,
    };
  },
);
