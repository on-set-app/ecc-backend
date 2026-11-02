# Same alerts as Souvie. Every alert emails the team.

locals {
  # An issue that reaches this many people in an hour wakes us up.
  many_users        = 5
  many_users_window = "1h"
  # Crash-free sessions target is 99.5%; below 99% in an hour is an alert (crash rate over 1%).
  crash_rate_alert_pct  = 1
  crash_rate_window_min = 60
}

resource "sentry_issue_alert" "many_users" {
  for_each     = sentry_project.this
  organization = var.organization
  project      = each.value.slug
  name         = "Issue seen by ${local.many_users}+ people in ${local.many_users_window}"
  action_match = "any"
  filter_match = "all"
  frequency    = 60

  conditions_v2 = [{
    event_unique_user_frequency = {
      comparison_type = "count"
      value           = local.many_users
      interval        = local.many_users_window
    }
  }]

  actions_v2 = [{
    notify_email = {
      target_type       = "Team"
      target_identifier = data.sentry_team.this.internal_id
      fallthrough_type  = "ActiveMembers"
    }
  }]
}

resource "sentry_metric_alert" "crash_rate" {
  organization   = var.organization
  project        = sentry_project.this["mobile"].slug
  name           = "Crash-free sessions under 99%"
  dataset        = "metrics"
  aggregate      = "percentage(sessions_crashed, sessions) AS _crash_rate_alert_aggregate"
  query          = ""
  time_window    = local.crash_rate_window_min
  threshold_type = 0 # above

  trigger {
    label           = "critical"
    alert_threshold = local.crash_rate_alert_pct
    threshold_type  = 0
    action {
      type              = "email"
      target_type       = "team"
      target_identifier = data.sentry_team.this.internal_id
    }
  }
}
