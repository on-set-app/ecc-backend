import { Injectable, Logger } from "@nestjs/common";

import type { NotificationSubjectType, NotificationType } from "@shared";

import { afterEventSettled } from "../../common/events/after-event-settled";
import { PrismaService } from "../../infra/prisma/prisma.service";
import { PushService, type PushPayload } from "../push/push.service";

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
  /**
   * Extra keys for the push's `data` (never overriding the standard ones).
   * Talent referral program: REFERRAL_SEAT_EARNED sends { type, seatsLeft }.
   */
  readonly data?: Readonly<Record<string, string | number | boolean>>;
}

// =============================================================================
// NotificationSender — the one write path for a user-facing notification.
// -----------------------------------------------------------------------------
// Renders in the recipient's locale (the stored fallback and the push text),
// classifies the delivery tier ONCE, stores the row WITH its tokens so the
// feed re-renders in whatever language the reader uses later, then pushes.
//
// `sendMany` is the same for one event that notifies many people: rows one
// by one, then a single batched push (round 4 C1).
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
      const push = await this.store(args, locale);
      // SILENT stops here: the row above already landed, so the user finds
      // it the next time they open the bell. Push delivery is best-effort;
      // PushService catches and logs its own errors.
      if (push) await this.pushAfterEvent(() => this.push.fanOut(push));
    } catch (err) {
      this.logFailure(args, err);
    }
  }

  /**
   * One event notifying many people (round 4 C1). Each row is stored as in
   * `send`, isolated so one failure never drops the others; then ONE
   * fan-out pushes the batch, so device tokens and app-icon badges come
   * from grouped queries instead of one count per recipient. Every row is
   * committed before the fan-out counts, so each badge includes its row.
   * Never throws; a failed locale lookup falls back to the default locale.
   */
  async sendMany(batch: readonly SendNotificationArgs[]): Promise<void> {
    if (batch.length === 0) return;
    const locales = await this.lookupLocalesOrDefault(batch);
    const pushes: PushPayload[] = [];
    for (const args of batch) {
      try {
        const locale = locales.get(args.recipientUserId) ?? coerceLocale(null);
        const push = await this.store(args, locale);
        if (push) pushes.push(push);
      } catch (err) {
        this.logFailure(args, err);
      }
    }
    if (pushes.length === 0) return;
    await this.pushAfterEvent(async () => {
      try {
        await this.push.fanOutMany(pushes);
      } catch (err) {
        this.logFailure(batch[0], err, batch.length);
      }
    });
  }

  /**
   * Push only after the row is written AND, inside a domain event, after
   * every other listener of that event has finished (round 4 C1 follow-up).
   * The app-icon badge is counted at send time and counts open threads with
   * unread chat, and the messaging listener closes threads for the same
   * events (reject/withdraw) concurrently with this one. Waiting for the
   * event to settle makes the badge include that write every time; outside
   * an event the push goes out at once. (The SYSTEM lines it writes for
   * shortlist and booking events never count toward the badge.)
   */
  private pushAfterEvent(push: () => Promise<unknown>): Promise<void> {
    return afterEventSettled(push);
  }

  /**
   * One query for every recipient's locale. A locale is cosmetic and the
   * row re-renders in the reader's language at read time anyway, so a
   * failed lookup falls back to the default for everyone (what `send` does
   * for a user with no locale) instead of dropping the notifications.
   */
  private async lookupLocalesOrDefault(
    batch: readonly SendNotificationArgs[],
  ): Promise<ReadonlyMap<string, SupportedLocale>> {
    try {
      return await this.lookupLocales(batch.map((a) => a.recipientUserId));
    } catch (err) {
      this.logger.warn(
        `Locale lookup failed for a batch of ${batch.length} ${
          batch[0].type
        } notifications; using the default locale: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return new Map();
    }
  }

  /**
   * Render in the recipient's locale, classify, store the row. Returns the
   * push to send, or null when the tier does not push (SILENT).
   */
  private async store(
    args: SendNotificationArgs,
    locale: SupportedLocale,
  ): Promise<PushPayload | null> {
    const rendered = renderNotification(args.type, locale, args.tokens);
    // ON-SET Phase 8: classified ONCE, here, and used for both the stored
    // row and the push. Deriving it twice would let the bell row claim a
    // tier the delivery did not honour.
    const priority = classifyPriority(args.type);
    const row = await this.notifications.record({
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
    if (!shouldPush(priority)) return null;
    return {
      recipientUserId: args.recipientUserId,
      priority,
      title: rendered.title,
      body: rendered.body,
      actionRoute: args.actionRoute,
      subjectType: args.subjectType,
      subjectId: args.subjectId,
      // The app marks this bell row read when the push is tapped.
      notificationId: row.id,
      ...(args.data ? { data: args.data } : {}),
    };
  }

  private async lookupLocale(userId: string): Promise<SupportedLocale> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { locale: true },
    });
    return coerceLocale(user?.locale);
  }

  private async lookupLocales(
    userIds: readonly string[],
  ): Promise<Map<string, SupportedLocale>> {
    const users = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(userIds)] } },
      select: { id: true, locale: true },
    });
    return new Map(users.map((u) => [u.id, coerceLocale(u.locale)]));
  }

  private logFailure(
    args: SendNotificationArgs,
    err: unknown,
    batchSize?: number,
  ): void {
    const who = batchSize
      ? `a batch of ${batchSize} (first user ${args.recipientUserId})`
      : `user ${args.recipientUserId}`;
    this.logger.error(
      `Failed to send ${args.type} notification to ${who}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
}
