import * as Sentry from "@sentry/node";

import type { AppConfig } from "../../config/env.schema";

let initialized = false;

export function initSentry(config: Pick<AppConfig, "env" | "sentryDsn">): void {
  if (initialized || !config.sentryDsn) return;
  Sentry.init({
    dsn: config.sentryDsn,
    environment: config.env,
    tracesSampleRate: config.env === "production" ? 0.1 : 1.0,
    profilesSampleRate: 0,
  });
  initialized = true;
}

export function captureError(
  error: unknown,
  context: Record<string, unknown> = {},
): void {
  if (!initialized) return;
  Sentry.captureException(error, { extra: context });
}

/** Cloud Run sends SIGTERM with 10 s grace: flush queued events in 2 s. */
const SENTRY_FLUSH_TIMEOUT_MS = 2_000;

export async function closeSentry(): Promise<void> {
  if (!initialized) return;
  await Sentry.close(SENTRY_FLUSH_TIMEOUT_MS);
  initialized = false;
}
