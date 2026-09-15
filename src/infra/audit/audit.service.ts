import { Injectable, Logger } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

import { PrismaService } from "../prisma/prisma.service";

/** Caller context worth keeping on an audit row — who acted from where. */
export interface AuditRequestContext {
  ip?: string;
  userAgent?: string;
}

/**
 * Shared AuditLog writer for admin actions. Best-effort by design: audit
 * failure must never roll back the action itself (the user-visible change
 * has already happened by the time we log it).
 */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** `actorId` is null only when no account is involved (e.g. unknown-email login). */
  async log(
    actorId: string | null,
    action: string,
    subjectType: string,
    subjectId: string,
    params?: Record<string, unknown>,
    ctx?: AuditRequestContext,
  ): Promise<void> {
    try {
      await this.prisma.auditLog.create({
        data: {
          actorId,
          action,
          subjectType,
          subjectId,
          params: (params ?? undefined) as Prisma.InputJsonValue | undefined,
          ...(ctx ? { ip: ctx.ip, userAgent: ctx.userAgent } : {}),
        },
      });
    } catch (error: unknown) {
      // Never rethrow — but a permanently broken audit pipe must be visible.
      this.logger.warn(
        `audit write failed: action=${action} subject=${subjectType}/${subjectId} — ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
