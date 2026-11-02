import { Injectable, Logger } from "@nestjs/common";

import { NotificationTypes, type NotificationType } from "@shared";

import { PrismaService } from "../../infra/prisma/prisma.service";
import {
  classifyPriority,
  shouldPush,
} from "../notification/notification.priority";
import { NotificationService } from "../notification/notification.service";
import {
  coerceLocale,
  renderNotification,
  type SupportedLocale,
} from "../notification/notification.templates";
import { PushService } from "../push/push.service";

import {
  MODERATION_NOTIFICATION_SUBJECTS,
  MODERATION_ROUTES,
} from "./moderation.constants";

// =============================================================================
// ModerationNotifier — tells people what an admin decided.
// -----------------------------------------------------------------------------
// Uses the existing write path (NotificationService.record + PushService)
// with the moderation NotificationTypes. Best-effort like the listener: the
// decision has already committed, so a failed render or push is logged and
// swallowed, never surfaced as a failed moderation action.
// =============================================================================

/** What a hide/unhide notification is about. */
export type ModeratedSubject =
  | { kind: "PROJECT"; projectId: string; title: string }
  | { kind: "TALENT_PROFILE"; talentId: string }
  | { kind: "PRODUCER_PROFILE"; producerId: string };

const SUBJECT_PHRASES: Record<
  SupportedLocale,
  { project: (title: string) => string; talent: string; producer: string }
> = {
  en: {
    project: (title) => `your project "${title}"`,
    talent: "your profile",
    producer: "your company profile",
  },
  ar: {
    project: (title) => `مشروعك «${title}»`,
    talent: "ملفك",
    producer: "صفحة شركتك",
  },
};

interface Delivery {
  readonly userId: string;
  readonly type: NotificationType;
  readonly tokens: { project?: string; reason?: string; subject?: string };
  readonly subjectType: string;
  readonly subjectId: string;
  readonly actionRoute: string | null;
}

@Injectable()
export class ModerationNotifier {
  private readonly logger = new Logger(ModerationNotifier.name);

  constructor(
    private readonly notifications: NotificationService,
    private readonly push: PushService,
    private readonly prisma: PrismaService,
  ) {}

  projectApproved(
    userId: string,
    project: { id: string; title: string },
  ): Promise<void> {
    return this.deliver(() => ({
      userId,
      type: NotificationTypes.ProjectApproved,
      tokens: { project: project.title },
      subjectType: MODERATION_NOTIFICATION_SUBJECTS.PROJECT,
      subjectId: project.id,
      actionRoute: MODERATION_ROUTES.project(project.id),
    }));
  }

  projectRejected(
    userId: string,
    project: { id: string; title: string },
    reason: string,
  ): Promise<void> {
    return this.deliver(() => ({
      userId,
      type: NotificationTypes.ProjectRejected,
      tokens: { project: project.title, reason },
      subjectType: MODERATION_NOTIFICATION_SUBJECTS.PROJECT,
      subjectId: project.id,
      actionRoute: MODERATION_ROUTES.project(project.id),
    }));
  }

  /** RESOLVE_WARN: the person behind the reported subject. */
  warning(userId: string, reportId: string, reason?: string): Promise<void> {
    return this.deliver(() => ({
      userId,
      type: NotificationTypes.ModerationWarning,
      tokens: { reason },
      subjectType: MODERATION_NOTIFICATION_SUBJECTS.REPORT,
      subjectId: reportId,
      actionRoute: null,
    }));
  }

  /** The reporter learns their report reached a decision (never which one). */
  reportResolved(userId: string, reportId: string): Promise<void> {
    return this.deliver(() => ({
      userId,
      type: NotificationTypes.ReportResolved,
      tokens: {},
      subjectType: MODERATION_NOTIFICATION_SUBJECTS.REPORT,
      subjectId: reportId,
      actionRoute: null,
    }));
  }

  contentHidden(
    userId: string,
    subject: ModeratedSubject,
    reason?: string,
  ): Promise<void> {
    return this.deliver((locale) => ({
      userId,
      type: NotificationTypes.ContentHidden,
      tokens: { subject: phrase(subject, locale), reason },
      ...target(subject),
    }));
  }

  contentRestored(userId: string, subject: ModeratedSubject): Promise<void> {
    return this.deliver((locale) => ({
      userId,
      type: NotificationTypes.ContentRestored,
      tokens: { subject: phrase(subject, locale) },
      ...target(subject),
    }));
  }

  private async deliver(
    build: (locale: SupportedLocale) => Delivery,
  ): Promise<void> {
    let delivery: Delivery | null = null;
    try {
      const locale = await this.lookupLocale(build("en").userId);
      delivery = build(locale);
      const rendered = renderNotification(
        delivery.type,
        locale,
        delivery.tokens,
      );
      const priority = classifyPriority(delivery.type);
      await this.notifications.record({
        userId: delivery.userId,
        type: delivery.type,
        priority,
        title: rendered.title,
        body: rendered.body,
        subjectType: delivery.subjectType,
        subjectId: delivery.subjectId,
        actionRoute: delivery.actionRoute,
      });
      if (!shouldPush(priority)) return;
      await this.push.fanOut({
        recipientUserId: delivery.userId,
        priority,
        title: rendered.title,
        body: rendered.body,
        actionRoute: delivery.actionRoute,
        subjectType: delivery.subjectType,
        subjectId: delivery.subjectId,
      });
    } catch (err: unknown) {
      this.logger.error(
        `Failed to deliver ${delivery?.type ?? "moderation"} notification: ${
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

function phrase(subject: ModeratedSubject, locale: SupportedLocale): string {
  const phrases = SUBJECT_PHRASES[locale];
  switch (subject.kind) {
    case "PROJECT":
      return phrases.project(subject.title);
    case "TALENT_PROFILE":
      return phrases.talent;
    case "PRODUCER_PROFILE":
      return phrases.producer;
  }
}

function target(
  subject: ModeratedSubject,
): Pick<Delivery, "subjectType" | "subjectId" | "actionRoute"> {
  switch (subject.kind) {
    case "PROJECT":
      return {
        subjectType: MODERATION_NOTIFICATION_SUBJECTS.PROJECT,
        subjectId: subject.projectId,
        actionRoute: MODERATION_ROUTES.project(subject.projectId),
      };
    case "TALENT_PROFILE":
      return {
        subjectType: MODERATION_NOTIFICATION_SUBJECTS.TALENT_PROFILE,
        subjectId: subject.talentId,
        actionRoute: MODERATION_ROUTES.talentProfile,
      };
    case "PRODUCER_PROFILE":
      return {
        subjectType: MODERATION_NOTIFICATION_SUBJECTS.PRODUCER_PROFILE,
        subjectId: subject.producerId,
        actionRoute: MODERATION_ROUTES.producerProfile,
      };
  }
}
