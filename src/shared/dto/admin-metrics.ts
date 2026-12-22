import { z } from "zod";

import { EgyptGovernorates } from "../taxonomy/egypt";

import type { ReportPriority } from "./report";

// =============================================================================
// Back-office metrics (Control Room, 2026-11-10). Read-only aggregates behind
// GET /v1/admin/metrics/**: the operator Command Center (queues + activity),
// founder Insights (KPIs, funnel, geography) and Team (decision speed).
// All day/week/month buckets are Cairo calendar periods (PLATFORM_TIMEZONE).
// Mirror in ecc-admin via `yarn sync:shared`.
// =============================================================================

// ---------------------------------------------------------------------------
// Ranges and buckets
// ---------------------------------------------------------------------------

export const MetricsRangeValues = ["7d", "30d", "90d", "12m"] as const;
export type MetricsRange = (typeof MetricsRangeValues)[number];

export const MetricsBucketValues = ["day", "week", "month"] as const;
export type MetricsBucket = (typeof MetricsBucketValues)[number];

/** Bucket size and count per range: the series always has `count` points. */
export const METRICS_RANGE_SHAPE = {
  "7d": { bucket: "day", count: 7 },
  "30d": { bucket: "day", count: 30 },
  "90d": { bucket: "week", count: 13 },
  "12m": { bucket: "month", count: 12 },
} as const satisfies Record<
  MetricsRange,
  { bucket: MetricsBucket; count: number }
>;

export const DEFAULT_METRICS_RANGE: MetricsRange = "30d";

export const MetricsRangeQuery = z.object({
  range: z.enum(MetricsRangeValues).default(DEFAULT_METRICS_RANGE),
});
export type MetricsRangeQuery = z.infer<typeof MetricsRangeQuery>;

// ---------------------------------------------------------------------------
// Queues (Command Center) — GET /v1/admin/metrics/queues
// ---------------------------------------------------------------------------

export const AdminQueueKeys = {
  PROJECTS: "projects",
  VERIFICATIONS: "verifications",
  REPORTS: "reports",
  BOOKING_ATTENTION: "bookingAttention",
} as const satisfies Record<string, string>;
export type AdminQueueKey =
  (typeof AdminQueueKeys)[keyof typeof AdminQueueKeys];
export const AdminQueueKeyValues = Object.values(AdminQueueKeys) as [
  AdminQueueKey,
  ...AdminQueueKey[],
];

/**
 * How long an item may wait before it is overdue. An item is "at risk" once
 * it has waited half its SLA. URGENT reports use their own, shorter SLA.
 */
export const ADMIN_QUEUE_SLA_HOURS = {
  projects: 24,
  verifications: 48,
  reports: 24,
  bookingAttention: 24,
} as const satisfies Record<AdminQueueKey, number>;
export const URGENT_REPORT_SLA_HOURS = 4;
/** The report priority that waits against URGENT_REPORT_SLA_HOURS. */
export const REPORT_PRIORITY_URGENT =
  "URGENT" as const satisfies ReportPriority;

/** Oldest items carried inline per queue. */
export const ADMIN_QUEUE_PREVIEW_LIMIT = 3;

export const AdminQueuePreview = z.object({
  id: z.string(),
  /** Project title, applicant name, report reason + subject, or booking project. */
  label: z.string(),
  /** One short secondary line (producer, verification kind, priority…). */
  detail: z.string().nullable(),
  /** When it entered the queue. */
  since: z.string().datetime(),
  overdue: z.boolean(),
});
export type AdminQueuePreview = z.infer<typeof AdminQueuePreview>;

export const AdminQueue = z.object({
  key: z.enum(AdminQueueKeyValues),
  open: z.number().int(),
  overdue: z.number().int(),
  atRisk: z.number().int(),
  /** Reports only: open URGENT count. 0 for other queues. */
  urgent: z.number().int(),
  oldestSince: z.string().datetime().nullable(),
  slaHours: z.number().int(),
  oldest: z.array(AdminQueuePreview),
});
export type AdminQueue = z.infer<typeof AdminQueue>;

export const AdminQueues = z.object({
  queues: z.array(AdminQueue),
  /**
   * UX phase B8: support requests still OPEN (GET /v1/admin/support-requests).
   * Not a queue entry: a support request has no SLA or priority here, and the
   * admin app's queue list keys on AdminQueueKey. Optional for older readers.
   */
  openSupportRequests: z.number().int().optional(),
  generatedAt: z.string().datetime(),
});
export type AdminQueues = z.infer<typeof AdminQueues>;

// ---------------------------------------------------------------------------
// Overview KPIs (Insights + Command Center strip) — GET …/overview?range=
// ---------------------------------------------------------------------------

export const KpiKeys = {
  TALENT_SIGNUPS: "talentSignups",
  PRODUCER_SIGNUPS: "producerSignups",
  PROJECTS_PUBLISHED: "projectsPublished",
  APPLICATIONS: "applications",
  BOOKINGS_ACCEPTED: "bookingsAccepted",
  BOOKED_EGP: "bookedEgp",
} as const satisfies Record<string, string>;
export type KpiKey = (typeof KpiKeys)[keyof typeof KpiKeys];
export const KpiKeyValues = Object.values(KpiKeys) as [KpiKey, ...KpiKey[]];

export const Kpi = z.object({
  key: z.enum(KpiKeyValues),
  /** Total within the range. */
  value: z.number(),
  /** Total within the equal-length period just before it. */
  previous: z.number(),
  /** One value per bucket, aligned with `bucketStarts`. */
  series: z.array(z.number()),
});
export type Kpi = z.infer<typeof Kpi>;

export const MetricsOverview = z.object({
  range: z.enum(MetricsRangeValues),
  bucket: z.enum(MetricsBucketValues),
  /** Cairo calendar day `YYYY-MM-DD` that starts each bucket, oldest first. */
  bucketStarts: z.array(z.string()),
  kpis: z.array(Kpi),
  /** Point-in-time totals (not range-bound). Excludes deleted accounts/content. */
  totals: z.object({
    talent: z.number().int(),
    producers: z.number().int(),
    liveProjects: z.number().int(),
    openRoles: z.number().int(),
  }),
  generatedAt: z.string().datetime(),
});
export type MetricsOverview = z.infer<typeof MetricsOverview>;

// ---------------------------------------------------------------------------
// Marketplace funnel — GET …/funnel?range=
// ---------------------------------------------------------------------------

export const FunnelStepKeys = {
  ROLES_OPENED: "rolesOpened",
  APPLICATIONS: "applications",
  SHORTLISTED: "shortlisted",
  BOOKINGS_ISSUED: "bookingsIssued",
  BOOKINGS_ACCEPTED: "bookingsAccepted",
  BOOKINGS_COMPLETED: "bookingsCompleted",
} as const satisfies Record<string, string>;
export type FunnelStepKey =
  (typeof FunnelStepKeys)[keyof typeof FunnelStepKeys];
export const FunnelStepKeyValues = Object.values(FunnelStepKeys) as [
  FunnelStepKey,
  ...FunnelStepKey[],
];

export const MetricsFunnel = z.object({
  range: z.enum(MetricsRangeValues),
  /** In funnel order. Each step counts records created in the range. */
  steps: z.array(
    z.object({ key: z.enum(FunnelStepKeyValues), value: z.number().int() }),
  ),
  health: z.object({
    /** Applications per role opened in the range (null when no roles). */
    applicationsPerRole: z.number().nullable(),
    /** Median hours from a role opening to its first application. */
    medianHoursToFirstApplication: z.number().nullable(),
    /** Accepted / (accepted + declined) bookings decided in the range, 0–100. */
    offerAcceptRatePct: z.number().nullable(),
    /** Roles closed in the range that had at least one accepted booking, 0–100. */
    fillRatePct: z.number().nullable(),
  }),
  generatedAt: z.string().datetime(),
});
export type MetricsFunnel = z.infer<typeof MetricsFunnel>;

// ---------------------------------------------------------------------------
// Geography — GET …/geo
// ---------------------------------------------------------------------------

export const MetricsGeoRow = z.object({
  governorate: z.enum(EgyptGovernorates),
  talent: z.number().int(),
  producers: z.number().int(),
  /** PUBLISHED, not hidden or deleted. */
  liveProjects: z.number().int(),
});
export type MetricsGeoRow = z.infer<typeof MetricsGeoRow>;

export const MetricsGeo = z.object({
  /** Every governorate, in EgyptGovernorates order, zeros included. */
  rows: z.array(MetricsGeoRow),
  generatedAt: z.string().datetime(),
});
export type MetricsGeo = z.infer<typeof MetricsGeo>;

// ---------------------------------------------------------------------------
// Activity feed — GET …/activity?limit=&before=
// ---------------------------------------------------------------------------

export const ActivityKinds = {
  TALENT_JOINED: "talentJoined",
  PRODUCER_JOINED: "producerJoined",
  PROJECT_SUBMITTED: "projectSubmitted",
  PROJECT_PUBLISHED: "projectPublished",
  APPLICATION: "application",
  BOOKING_ACCEPTED: "bookingAccepted",
  REPORT_FILED: "reportFiled",
  VERIFICATION_SUBMITTED: "verificationSubmitted",
  ADMIN_ACTION: "adminAction",
} as const satisfies Record<string, string>;
export type ActivityKind = (typeof ActivityKinds)[keyof typeof ActivityKinds];
export const ActivityKindValues = Object.values(ActivityKinds) as [
  ActivityKind,
  ...ActivityKind[],
];

/** Kinds that raise a notification (badge, drawer item, sound). */
export const NOTIFYING_ACTIVITY_KINDS: readonly ActivityKind[] = [
  ActivityKinds.PROJECT_SUBMITTED,
  ActivityKinds.REPORT_FILED,
  ActivityKinds.VERIFICATION_SUBMITTED,
];

export const ACTIVITY_DEFAULT_LIMIT = 30;
export const ACTIVITY_MAX_LIMIT = 100;

export const ActivityQuery = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(ACTIVITY_MAX_LIMIT)
    .default(ACTIVITY_DEFAULT_LIMIT),
  /** Items strictly older than this instant (the last item's `at`). */
  before: z.string().datetime().optional(),
});
export type ActivityQuery = z.infer<typeof ActivityQuery>;

export const ActivitySubjectTypeValues = [
  "user",
  "project",
  "application",
  "booking",
  "report",
  "verification",
] as const;
export type ActivitySubjectType = (typeof ActivitySubjectTypeValues)[number];

export const ActivityItem = z.object({
  /** Stable across polls: `${kind}:${sourceRowId}`. */
  id: z.string(),
  kind: z.enum(ActivityKindValues),
  at: z.string().datetime(),
  /** Who did it: a display name, a company or an admin email. */
  actor: z.string().nullable(),
  /** What it was about, e.g. a project or role title. */
  target: z.string().nullable(),
  /** Admin actions: the audit action string (e.g. "admin.project_approve"). */
  action: z.string().nullable(),
  /** Reports: priority; projects: type; otherwise null. */
  tag: z.string().nullable(),
  /** Round 4 set 3 — projects: the type key (next to `tag`); otherwise null. */
  typeKey: z.string().nullable(),
  subject: z
    .object({ type: z.enum(ActivitySubjectTypeValues), id: z.string() })
    .nullable(),
});
export type ActivityItem = z.infer<typeof ActivityItem>;

export const ActivityFeed = z.object({
  items: z.array(ActivityItem),
  /** Pass as `before` for the next page; null at the end. */
  nextBefore: z.string().datetime().nullable(),
});
export type ActivityFeed = z.infer<typeof ActivityFeed>;

// ---------------------------------------------------------------------------
// Team — GET …/team?range=
// ---------------------------------------------------------------------------

export const TeamOperator = z.object({
  userId: z.string(),
  email: z.string().nullable(),
  /** Audit rows with an `admin.*` decision action in the range. */
  decisions: z.number().int(),
  approvals: z.number().int(),
  rejections: z.number().int(),
  lastActiveAt: z.string().datetime().nullable(),
});
export type TeamOperator = z.infer<typeof TeamOperator>;

export const TeamDecisionSpeed = z.object({
  /**
   * Every queue, projects first. Projects wait from submittedAt to
   * moderatedAt; decisions on projects submitted before submittedAt existed
   * are left out (no true submit time).
   */
  queue: z.enum(AdminQueueKeyValues),
  decided: z.number().int(),
  medianHours: z.number().nullable(),
  p90Hours: z.number().nullable(),
  withinSlaPct: z.number().nullable(),
});
export type TeamDecisionSpeed = z.infer<typeof TeamDecisionSpeed>;

export const MetricsTeam = z.object({
  range: z.enum(MetricsRangeValues),
  operators: z.array(TeamOperator),
  speed: z.array(TeamDecisionSpeed),
  /**
   * Admin decisions by Cairo weekday × hour: 7 rows (0 = Saturday, the
   * Egyptian week start) of 24 columns.
   */
  heatmap: z.array(z.array(z.number().int()).length(24)).length(7),
  generatedAt: z.string().datetime(),
});
export type MetricsTeam = z.infer<typeof MetricsTeam>;

/**
 * Audit actions that count as an operator decision, and whether each is an
 * approval or a rejection (null = neither, e.g. a resolve or hide).
 */
export const ADMIN_DECISION_ACTIONS = {
  "admin.project_approve": "approve",
  "admin.project_reject": "reject",
  "admin.verification_approve": "approve",
  "admin.verification_reject": "reject",
  // Report resolutions are written as `report.${action.toLowerCase()}`.
  "report.dismiss": null,
  "report.resolve_warn": null,
  "report.resolve_hide_subject": null,
  "admin.booking_attention_resolve": null,
  "admin.content_hide": null,
  "admin.content_unhide": null,
  "admin.user_suspend": null,
  "admin.user_unsuspend": null,
  "admin.user_restore": null,
} as const satisfies Record<string, "approve" | "reject" | null>;
export type AdminDecisionAction = keyof typeof ADMIN_DECISION_ACTIONS;
