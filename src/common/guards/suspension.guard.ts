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
    // No write exemptions. Self-delete used to be one (as a data right),
    // but deleting locks the account and hid the suspension from the admin
    // user page; a suspended user deletes through support (QA 2026-11-02).
    if (READ_METHODS.has(req.method)) return true;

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
