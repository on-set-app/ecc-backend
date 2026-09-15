import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
} from "@nestjs/common";
import type { Request } from "express";

import { AppConfigService } from "../../config/config.service";
import { PrincipalStatusService } from "../../infra/principal/principal-status.service";
import { AccountSuspendedError } from "../errors/domain-errors";

// =============================================================================
// SuspensionGuard — enforcement half of admin suspension (back-office M7).
// Confirmed semantics: a suspended account can sign in and READ; every write
// is refused with ACCOUNT_SUSPENDED carrying the reason + appeal contact.
//
// Registered globally after JwtAuthGuard/RolesGuard. Only mutating requests
// by an authenticated non-admin consult the principal status (cached, and
// already warm from JwtAuthGuard on the same request) — reads never do.
// =============================================================================
const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

// Writes a suspended user may still perform: deleting their own account is a
// data-subject right, not a platform action.
const ALLOWED_WRITES: ReadonlyArray<{ method: string; path: RegExp }> = [
  { method: "DELETE", path: /^\/v1\/me\/?$/ },
];

@Injectable()
export class SuspensionGuard implements CanActivate {
  constructor(
    private readonly principals: PrincipalStatusService,
    private readonly config: AppConfigService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Request>();
    const user = req.user;
    if (!user || user.role === "ADMIN") return true;
    if (READ_METHODS.has(req.method)) return true;
    if (
      ALLOWED_WRITES.some(
        (rule) => rule.method === req.method && rule.path.test(req.path),
      )
    ) {
      return true;
    }

    const status = await this.principals.getStatus(user.userId);
    if (!status?.suspendedAt) return true;

    const appealContact = this.config.support.contactEmail;
    const reason = status.suspensionReason ?? "No reason recorded";
    throw new AccountSuspendedError(
      "Account suspended",
      `Your account is suspended: ${reason}. Contact ${appealContact} to appeal.`,
      { reason, suspendedAt: status.suspendedAt, appealContact },
    );
  }
}
