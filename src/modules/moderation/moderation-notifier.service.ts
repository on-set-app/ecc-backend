import { Injectable } from "@nestjs/common";

import { NotificationTypes } from "@shared";

import {
  NotificationSender,
  type SendNotificationArgs,
} from "../notification/notification.sender";

import {
  MODERATION_NOTIFICATION_SUBJECTS,
  MODERATION_ROUTES,
} from "./moderation.constants";

// =============================================================================
// ModerationNotifier — tells people what an admin decided.
// -----------------------------------------------------------------------------
// Builds each outcome as a NotificationSender request; the sender renders it
// in the recipient's locale, stores its tokens, classifies and pushes. Like
// every NotificationSender call it never throws: the decision has already
// committed.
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

type NotificationSendRequest = SendNotificationArgs;

@Injectable()
export class ModerationNotifier {
  constructor(private readonly sender: NotificationSender) {}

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

  private send(request: NotificationSendRequest): Promise<void> {
    return this.sender.send(request);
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
