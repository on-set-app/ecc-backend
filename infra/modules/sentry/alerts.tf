# Alerts: deferred (2026-11-02).
#
# Souvie's two alerts (issue seen by 5+ people in an hour; mobile crash-free sessions
# under 99%) used sentry_issue_alert and sentry_metric_alert. Both are deprecated, and
# for this new org Sentry answers 404 on the legacy /rules/ and /alert-rules/ endpoints
# they call. Each project keeps Sentry's default "new issue" email alert
# (default_rules = true in main.tf) until these are rebuilt on sentry_alert and
# sentry_metric_monitor.
