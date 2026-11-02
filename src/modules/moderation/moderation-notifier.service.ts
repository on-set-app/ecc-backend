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
// Every outcome is built as the lifecycle slice's `NotificationSender.send`
// request ({ type, recipientUserId, tokens, subjectType, subjectId,
// actionRoute }, tokens per that contract). Until that sender merges,
// `send()` below renders it locally and writes through the existing
// NotificationService.record + push path; at merge, `send()` becomes a
// one-line delegation and nothing else here changes.
//
// Best-effort like the listener: the decision has already committed, so a
// failed render or push is logged and swallowed.
// =============================================================================

/** Report subject types as the lifecycle contract names them. */
export type ModeratedSubjectType =
  | "TALENT_PROFILE"
  | "PRODUCER_PROFILE"
  | "PROJECT"
  | "MESSAGE";

/** What a hide/unhide notification is about. */
export type ModeratedSubject =
  | { kind: "PROJECT"; projectId: string; title: string }
  | { kind: "TALENT_PROFILE"; talentId: string }
  | { kind: "PRODUCER_PROFILE"; producerId: string }
  | { kind: "MESSAGE"; messageId: string; threadId: string | null };

/** Tokens per the lifecycle NotificationSender contract. */
export interface ModerationTokens {
  project?: string;
  reason?: string;
  subjectType?: ModeratedSubjectType;
  subjectTitle?: string;
}

/** Exactly the shape of lifecycle's `NotificationSender.send(request)`. */
export interface NotificationSendRequest {
  readonly type: NotificationType;
  readonly recipientUserId: string;
  readonly tokens: ModerationTokens;
  readonly subjectType: string;
  readonly subjectId: string;
  readonly actionRoute: string | null;
}

const SUBJECT_PHRASES: Record<
  SupportedLocale,
  Record<ModeratedSubjectType, (title?: string) => string>
> = {
  en: {
    PROJECT: (title) => (title ? `your project "${title}"` : "your project"),
    TALENT_PROFILE: () => "your profile",
    PRODUCER_PROFILE: () => "your company profile",
    MESSAGE: () => "one of your messages",
  },
  ar: {
    PROJECT: (title) => (title ? `مشروعك «${title}»` : "مشروعك"),
    TALENT_PROFILE: () => "ملفك",
    PRODUCER_PROFILE: () => "صفحة شركتك",
    MESSAGE: () => "رسالة من رسايلك",
  },
};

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
    return this.send({
      type: NotificationTypes.ProjectApproved,
      recipientUserId: userId,
      tokens: { project: project.title },
      subjectType: MODERATION_NOTIFICATION_SUBJECTS.PROJECT,
      subjectId: project.id,
      actionRoute: MODERATION_ROUTES.project(project.id),
    });
  }

  projectRejected(
    userId: string,
    project: { id: string; title: string },
    reason: string,
  ): Promise<void> {
    return this.send({
      type: NotificationTypes.ProjectRejected,
      recipientUserId: userId,
      tokens: { project: project.title, reason },
      subjectType: MODERATION_NOTIFICATION_SUBJECTS.PROJECT,
      subjectId: project.id,
      actionRoute: MODERATION_ROUTES.project(project.id),
    });
  }

  /** RESOLVE_WARN: the person behind the reported subject. */
  warning(userId: string, reportId: string, reason?: string): Promise<void> {
    return this.send({
      type: NotificationTypes.ModerationWarning,
      recipientUserId: userId,
      tokens: { reason },
      subjectType: MODERATION_NOTIFICATION_SUBJECTS.REPORT,
      subjectId: reportId,
      actionRoute: null,
    });
  }

  /** The reporter learns their report reached a decision — never which one. */
  reportResolved(userId: string, reportId: string): Promise<void> {
    return this.send({
      type: NotificationTypes.ReportResolved,
      recipientUserId: userId,
      tokens: {},
      subjectType: MODERATION_NOTIFICATION_SUBJECTS.REPORT,
      subjectId: reportId,
      actionRoute: null,
    });
  }

  contentHidden(
    userId: string,
    subject: ModeratedSubject,
    reason?: string,
  ): Promise<void> {
    return this.send({
      type: NotificationTypes.ContentHidden,
      recipientUserId: userId,
      tokens: { ...subjectTokens(subject), reason },
      ...target(subject),
    });
  }

  contentRestored(userId: string, subject: ModeratedSubject): Promise<void> {
    return this.send({
      type: NotificationTypes.ContentRestored,
      recipientUserId: userId,
      tokens: subjectTokens(subject),
      ...target(subject),
    });
  }

  /**
   * Stand-in for lifecycle's NotificationSender.send(request). Replace the
   * body with `return this.sender.send(request)` at merge.
   */
  private async send(request: NotificationSendRequest): Promise<void> {
    try {
      const locale = await this.lookupLocale(request.recipientUserId);
      const { subjectType, subjectTitle, ...plain } = request.tokens;
      const rendered = renderNotification(request.type, locale, {
        ...plain,
        ...(subjectType
          ? { subject: SUBJECT_PHRASES[locale][subjectType](subjectTitle) }
          : {}),
      });
      const priority = classifyPriority(request.type);
      await this.notifications.record({
        userId: request.recipientUserId,
        type: request.type,
        priority,
        title: rendered.title,
        body: rendered.body,
        subjectType: request.subjectType,
        subjectId: request.subjectId,
        actionRoute: request.actionRoute,
      });
      if (!shouldPush(priority)) return;
      await this.push.fanOut({
        recipientUserId: request.recipientUserId,
        priority,
        title: rendered.title,
        body: rendered.body,
        actionRoute: request.actionRoute,
        subjectType: request.subjectType,
        subjectId: request.subjectId,
      });
    } catch (err: unknown) {
      this.logger.error(
        `Failed to deliver ${request.type} notification: ${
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

function subjectTokens(subject: ModeratedSubject): ModerationTokens {
  return subject.kind === "PROJECT"
    ? { subjectType: "PROJECT", subjectTitle: subject.title }
    : { subjectType: subject.kind };
}

function target(
  subject: ModeratedSubject,
): Pick<NotificationSendRequest, "subjectType" | "subjectId" | "actionRoute"> {
  switch (subject.kind) {
    case "PROJECT":
      return {
        subjectType: MODERATION_NOTIFICATION_SUBJECTS.PROJECT,
        subjectId: subject.projectId,
        actionRoute: MODERATION_ROUTES.project(subject.projectId),
      };
    case "TALENT_PROFILE":
      return {
        subjectType: MODERATION_NOTIFICATION_SUBJECTS.PROFILE,
        subjectId: subject.talentId,
        actionRoute: MODERATION_ROUTES.talentProfile,
      };
    case "PRODUCER_PROFILE":
      return {
        subjectType: MODERATION_NOTIFICATION_SUBJECTS.PROFILE,
        subjectId: subject.producerId,
        actionRoute: MODERATION_ROUTES.producerProfile,
      };
    case "MESSAGE":
      return {
        subjectType: MODERATION_NOTIFICATION_SUBJECTS.MESSAGE,
        subjectId: subject.messageId,
        actionRoute: subject.threadId ? `/threads/${subject.threadId}` : null,
      };
  }
}
