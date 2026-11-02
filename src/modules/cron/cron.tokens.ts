/** DI token: the Google ID-token verifier (an OAuth2Client in production). */
export const CRON_ID_TOKEN_VERIFIER = Symbol("CRON_ID_TOKEN_VERIFIER");

/** DI token: every provider that owns cron jobs (CronJobSource[]). */
export const CRON_JOB_SOURCES = Symbol("CRON_JOB_SOURCES");
