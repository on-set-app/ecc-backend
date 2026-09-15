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
