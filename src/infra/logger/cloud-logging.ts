// =============================================================================
// Pino level -> Google Cloud Logging severity.
// -----------------------------------------------------------------------------
// Cloud Run ships stdout JSON lines to Cloud Logging, which reads the
// `severity` field; without it every line lands as DEFAULT and error-rate
// alerts and log filters by severity see nothing. The numeric pino `level`
// is kept for anything that already filters on it.
// =============================================================================

const SEVERITY_BY_PINO_LABEL: Readonly<Record<string, string>> = {
  trace: "DEBUG",
  debug: "DEBUG",
  info: "INFO",
  warn: "WARNING",
  error: "ERROR",
  fatal: "CRITICAL",
};

const DEFAULT_SEVERITY = "DEFAULT";

export function cloudLoggingLevel(
  label: string,
  level: number,
): { severity: string; level: number } {
  return { severity: SEVERITY_BY_PINO_LABEL[label] ?? DEFAULT_SEVERITY, level };
}
