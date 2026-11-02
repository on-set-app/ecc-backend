// =============================================================================
// Moderation constants (QA 2026-11-02). Shared by the project, verification,
// report and admin-user moderation paths so the audit actions, notification
// subject keys and mobile routes are spelled once.
// =============================================================================

/** AuditLog.action values written by the moderation surface. */
export const MODERATION_AUDIT_ACTIONS = {
  PROJECT_APPROVE: "admin.project_approve",
  PROJECT_REJECT: "admin.project_reject",
  CONTENT_HIDE: "admin.content_hide",
  CONTENT_UNHIDE: "admin.content_unhide",
} as const satisfies Record<string, string>;

/** AuditLog.subjectType for hide/unhide rows, keyed by report subject type. */
export const HIDEABLE_AUDIT_SUBJECT = {
  PROJECT: "project",
  TALENT_PROFILE: "talent_profile",
  PRODUCER_PROFILE: "producer_profile",
} as const satisfies Record<string, string>;

/**
 * Notification.subjectType for moderation rows — the subject types the
 * lifecycle slice adds to NotificationSubjectType (project, profile,
 * message, report). Until that merges, the read mapper folds them to
 * "application"; the deep link travels in actionRoute either way.
 */
export const MODERATION_NOTIFICATION_SUBJECTS = {
  PROJECT: "project",
  PROFILE: "profile",
  MESSAGE: "message",
  REPORT: "report",
} as const satisfies Record<string, string>;

/** Mobile (Expo Router) deep links for moderation outcomes. */
export const MODERATION_ROUTES = {
  project: (projectId: string): string => `/projects/${projectId}`,
  talentProfile: "/profile-edit",
  producerProfile: "/producer-profile-edit",
} as const;

/**
 * The marker anti-leakage writes in place of a phone/email/URL
 * (common/anti-leakage `REPLACEMENT`). Project text is stored redacted, so
 * the review signal looks for this marker, and "Hide the subject" uses the
 * same string to redact a message (messages have no hide state).
 */
export const CONTACT_REDACTION_MARKER = "[hidden]";
