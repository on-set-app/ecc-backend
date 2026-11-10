import { Injectable, Logger } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import type { Prisma } from "@prisma/client";

import { Events, type AuditLoggedPayload } from "@shared";

import { emitSettled } from "../../common/events/emit-settled";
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
 *
 * After a successful write it announces `Events.AuditLogged`, awaited so
 * listeners (the admin metrics cache) finish before the response. It knows
 * nothing about who listens.
 */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventEmitter2,
  ) {}

  /** `actorId` is null only when no account is involved (e.g. unknown-email login). */
  async log(
    actorId: string | null,
    action: string,
    subjectType: string,
    subjectId: string,
    params?: Record<string, unknown>,
    ctx?: AuditRequestContext,
  ): Promise<void> {
    const written = await this.write(
      actorId,
      action,
      subjectType,
      subjectId,
      params,
      ctx,
    );
    if (!written) return;
    const payload: AuditLoggedPayload = { action, subjectType, subjectId };
    await emitSettled(this.events, Events.AuditLogged, payload);
  }

  /** True once the row is written; false when the write failed (logged, never thrown). */
  private async write(
    actorId: string | null,
    action: string,
    subjectType: string,
    subjectId: string,
    params?: Record<string, unknown>,
    ctx?: AuditRequestContext,
  ): Promise<boolean> {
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
      return true;
    } catch (error: unknown) {
      // Never rethrow — but a permanently broken audit pipe must be visible.
      this.logger.warn(
        `audit write failed: action=${action} subject=${subjectType}/${subjectId} — ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return false;
    }
  }
}
