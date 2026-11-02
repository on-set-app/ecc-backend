import { Injectable, Logger } from "@nestjs/common";

import type { NotificationSubjectType, NotificationType } from "@shared";

import { PrismaService } from "../../infra/prisma/prisma.service";
import { PushService } from "../push/push.service";

import { NotificationService } from "./notification.service";
import { classifyPriority, shouldPush } from "./notification.priority";
import {
  coerceLocale,
  renderNotification,
  type RenderTokens,
  type SupportedLocale,
} from "./notification.templates";

export interface SendNotificationArgs {
  readonly type: NotificationType;
  readonly recipientUserId: string;
  /** Template tokens. Stored on the row and re-rendered at read time. */
  readonly tokens: RenderTokens;
  readonly subjectType: NotificationSubjectType;
  readonly subjectId: string;
  readonly actionRoute: string | null;
}

// =============================================================================
// NotificationSender — the one write path for a user-facing notification.
// -----------------------------------------------------------------------------
// Renders in the recipient's locale (the stored fallback and the push text),
// classifies the delivery tier ONCE, stores the row WITH its tokens so the
// feed re-renders in whatever language the reader uses later, then pushes.
//
// Used by NotificationListener for domain events and exported for modules
// that notify directly (the admin moderation outcomes). Never throws: by the
// time anyone notifies, the domain write has committed, and a failed
// notification must not masquerade as the operation failing.
// =============================================================================

@Injectable()
export class NotificationSender {
  private readonly logger = new Logger(NotificationSender.name);

  constructor(
    private readonly notifications: NotificationService,
    private readonly prisma: PrismaService,
    private readonly push: PushService,
  ) {}

  async send(args: SendNotificationArgs): Promise<void> {
    try {
      const locale = await this.lookupLocale(args.recipientUserId);
      const rendered = renderNotification(args.type, locale, args.tokens);
      // ON-SET Phase 8: classified ONCE, here, and used for both the stored
      // row and the push. Deriving it twice would let the bell row claim a
      // tier the delivery did not honour.
      const priority = classifyPriority(args.type);
      await this.notifications.record({
        userId: args.recipientUserId,
        type: args.type,
        priority,
        title: rendered.title,
        body: rendered.body,
        subjectType: args.subjectType,
        subjectId: args.subjectId,
        actionRoute: args.actionRoute,
        params: { ...args.tokens },
      });
      // SILENT stops here: the row above already landed, so the user finds
      // it the next time they open the bell. Push delivery is best-effort;
      // PushService catches and logs its own errors.
      if (!shouldPush(priority)) return;
      await this.push.fanOut({
        recipientUserId: args.recipientUserId,
        priority,
        title: rendered.title,
        body: rendered.body,
        actionRoute: args.actionRoute,
        subjectType: args.subjectType,
        subjectId: args.subjectId,
      });
    } catch (err) {
      this.logger.error(
        `Failed to send ${args.type} notification to user ${args.recipientUserId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private async lookupLocale(userId: string): Promise<SupportedLocale> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { locale: true },
    });
    return coerceLocale(user?.locale);
  }
}
