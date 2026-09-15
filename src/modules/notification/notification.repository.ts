import { Injectable } from "@nestjs/common";
import type {
  Notification,
  NotificationPriority,
  NotificationType,
  Prisma,
} from "@prisma/client";

import { PrismaService } from "../../infra/prisma/prisma.service";

export interface ListForUserFilter {
  readonly unreadOnly: boolean;
  readonly cursorId?: string;
  readonly limit: number;
}

export interface CreateNotificationData {
  readonly userId: string;
  readonly type: NotificationType;
  readonly title: string;
  readonly body: string;
  readonly subjectType: string;
  readonly subjectId: string;
  readonly actionRoute?: string | null;
  /**
   * ON-SET Phase 8 delivery tier. Required, not optional: a caller that
   * forgets it would silently take the column default, which is the one way
   * a classification decision could go unmade without anyone noticing.
   */
  readonly priority: NotificationPriority;
}

@Injectable()
export class NotificationRepository {
  constructor(private readonly prisma: PrismaService) {}

  // ---------------------------------------------------------------------------
  // Reads
  // ---------------------------------------------------------------------------

  /**
   * Return one notification by id, scoped by userId so the caller can
   * enforce ownership in a single round-trip. Returns null if either the
   * id is unknown OR the notification belongs to another user — leaking
   * "exists but not yours" via 404 instead of 403.
   */
  findByIdForUser(id: string, userId: string): Promise<Notification | null> {
    return this.prisma.notification.findFirst({
      where: { id, userId },
    });
  }

  listForUser(
    userId: string,
    filter: ListForUserFilter,
  ): Promise<Notification[]> {
    const where: Prisma.NotificationWhereInput = {
      userId,
      ...(filter.unreadOnly ? { readAt: null } : {}),
    };
    return this.prisma.notification.findMany({
      where,
      take: filter.limit + 1,
      ...(filter.cursorId ? { cursor: { id: filter.cursorId }, skip: 1 } : {}),
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
  }

  /**
   * Count unread for a user. Uses the (userId, readAt) index to keep this
   * sub-millisecond even when the user has thousands of notifications —
   * Postgres can answer NULL-equality from the index alone.
   */
  countUnread(userId: string): Promise<number> {
    return this.prisma.notification.count({
      where: { userId, readAt: null },
    });
  }

  // ---------------------------------------------------------------------------
  // Writes
  // ---------------------------------------------------------------------------

  create(data: CreateNotificationData): Promise<Notification> {
    return this.prisma.notification.create({
      data: {
        userId: data.userId,
        type: data.type,
        priority: data.priority,
        title: data.title,
        body: data.body,
        subjectType: data.subjectType,
        subjectId: data.subjectId,
        actionRoute: data.actionRoute ?? null,
      },
    });
  }

  /**
   * Mark a single notification as read. No-op (returns null) if the row
   * is already read — caller can ignore. Caller is expected to have
   * already verified ownership via findByIdForUser.
   */
  async markAsRead(id: string): Promise<Notification | null> {
    const result = await this.prisma.notification.updateMany({
      where: { id, readAt: null },
      data: { readAt: new Date() },
    });
    if (result.count === 0) return null;
    return this.prisma.notification.findUnique({ where: { id } });
  }

  /**
   * Bulk mark-all-as-read. Returns the count of rows actually flipped so
   * the caller can return a confirmation summary to the user.
   */
  async markAllAsRead(userId: string): Promise<number> {
    const result = await this.prisma.notification.updateMany({
      where: { userId, readAt: null },
      data: { readAt: new Date() },
    });
    return result.count;
  }
}
