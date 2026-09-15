import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
} from "@nestjs/common";
import type { Request } from "express";

import { AppConfigService } from "../../config/config.service";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { AccountSuspendedError } from "../errors/domain-errors";

// =============================================================================
// SuspensionGuard — enforcement half of admin suspension (back-office M7).
// Confirmed semantics: a suspended account can sign in and READ; every write
// is refused with ACCOUNT_SUSPENDED carrying the reason + appeal contact.
//
// Registered globally after JwtAuthGuard/RolesGuard. Only mutating requests
// by an authenticated non-admin cost a lookup — reads never do, so the hot
// path is untouched and a suspension still takes effect immediately.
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
    private readonly prisma: PrismaService,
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

    const row = await this.prisma.user.findUnique({
      where: { id: user.userId },
      select: { suspendedAt: true, suspensionReason: true },
    });
    if (!row?.suspendedAt) return true;

    const appealContact = this.config.support.contactEmail;
    const reason = row.suspensionReason ?? "No reason recorded";
    throw new AccountSuspendedError(
      "Account suspended",
      `Your account is suspended: ${reason}. Contact ${appealContact} to appeal.`,
      { reason, suspendedAt: row.suspendedAt.toISOString(), appealContact },
    );
  }
}
