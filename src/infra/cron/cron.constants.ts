// =============================================================================
// Cron job names, lock lifetimes and run modes.
// -----------------------------------------------------------------------------
// The names are the public contract with Cloud Scheduler: each job POSTs
// /v1/internal/cron/<name>, and the jobs are declared in
// infra/modules/gcp/scheduler.tf (`cron-<name>`). Renaming one here means
// renaming it there, in the same change.
// =============================================================================

export const CRON_JOB_NAMES = {
  SHOOT_REMINDER: "shoot-reminder",
  SHOOT_DAY: "shoot-day",
  RATING_REMINDER: "rating-reminder",
  VERIFICATION_RETENTION: "verification-retention",
  PROJECT_APPLY_DEADLINE: "project-apply-deadline",
  SAVED_ROLE_DEADLINE: "saved-role-deadline",
  BOOKING_AUTO_COMPLETE: "booking-auto-complete",
  TAPE_RETENTION: "tape-retention",
  // ON-SET 2 (T-05): saved-search alerts, one job per swept frequency.
  SAVED_SEARCH_INSTANT: "saved-search-instant",
  SAVED_SEARCH_DAILY: "saved-search-daily",
  // Round 4 set 2: deletes lapsed AuthRateLimit rows.
  AUTH_RATE_LIMIT_SWEEP: "auth-rate-limit-sweep",
  // Round 4 set 2: producer approvals end after 12 months.
  PRODUCER_VERIFICATION_EXPIRY: "producer-verification-expiry",
} as const satisfies Record<string, string>;

export type CronJobName = (typeof CRON_JOB_NAMES)[keyof typeof CRON_JOB_NAMES];

const CRON_JOB_NAME_SET: ReadonlySet<string> = new Set(
  Object.values(CRON_JOB_NAMES),
);

export function isCronJobName(value: unknown): value is CronJobName {
  return typeof value === "string" && CRON_JOB_NAME_SET.has(value);
}

/** Lock lifetimes: a backstop for a crashed holder, so generous but bounded. */
export const CRON_LOCK_TTL = {
  hourly: 15 * 60_000,
  daily: 30 * 60_000,
} as const;

/**
 * Who fires the sweeps.
 *   in-process  @nestjs/schedule timers inside the API (local development)
 *   http        Cloud Scheduler calls /v1/internal/cron/:name; no timers
 * Cloud Run gives CPU only during a request, so timers there would never fire
 * reliably, and a warm instance firing them too would double the work.
 */
export const CRON_MODES = {
  IN_PROCESS: "in-process",
  HTTP: "http",
} as const satisfies Record<string, string>;

export type CronMode = (typeof CRON_MODES)[keyof typeof CRON_MODES];

export const CRON_MODE_ENV_KEY = "CRON_MODE";

/**
 * Read before the config module validates the environment, because the
 * module list is fixed at import time. `CRON_MODE` wins; otherwise
 * production means `http` and everything else `in-process`.
 */
export function resolveCronMode(env: NodeJS.ProcessEnv): CronMode {
  const explicit = env[CRON_MODE_ENV_KEY];
  if (explicit === CRON_MODES.HTTP || explicit === CRON_MODES.IN_PROCESS) {
    return explicit;
  }
  return env.NODE_ENV === "production"
    ? CRON_MODES.HTTP
    : CRON_MODES.IN_PROCESS;
}
