# Uptime checks every 5 minutes from 3 regions; email after 2 failed rounds (as Souvie).
# The API is checked through api.<domain> (the Worker in front of Cloud Run), so a broken
# proxy pages too. /v1/health/ready pings Postgres and Redis. Cold starts: 10 s timeout.

resource "google_project_service" "monitoring" {
  service            = "monitoring.googleapis.com"
  disable_on_destroy = false
}

resource "google_monitoring_notification_channel" "admin_email" {
  display_name = "Admin email"
  type         = "email"
  labels = {
    email_address = var.alert_email
  }
  depends_on = [google_project_service.monitoring]
}

locals {
  uptime_targets = {
    api   = { name = "API", host = var.api_host, path = "/v1/health/ready", where = "Cloud Run logs for service \"api\" in ${var.region}, then the api-proxy Worker" }
    admin = { name = "Admin", host = var.admin_host, path = "/login", where = "the on-set-admin Worker in the Cloudflare dashboard" }
  }
}

resource "google_monitoring_uptime_check_config" "health" {
  for_each         = local.uptime_targets
  display_name     = "${each.value.name} ${each.value.path}"
  timeout          = "10s"
  period           = "300s"
  selected_regions = ["EUROPE", "USA_VIRGINIA", "ASIA_PACIFIC"]

  http_check {
    path         = each.value.path
    port         = 443
    use_ssl      = true
    validate_ssl = true
    accepted_response_status_codes {
      status_class = "STATUS_CLASS_2XX"
    }
  }

  monitored_resource {
    type = "uptime_url"
    labels = {
      project_id = var.project_id
      host       = each.value.host
    }
  }

  depends_on = [google_project_service.monitoring]
}

resource "google_monitoring_alert_policy" "down" {
  for_each     = local.uptime_targets
  display_name = "${each.value.name} ${each.value.path} failing"
  combiner     = "OR"

  conditions {
    display_name = "Uptime check failing in 2+ regions"
    condition_threshold {
      filter          = "metric.type=\"monitoring.googleapis.com/uptime_check/check_passed\" AND resource.type=\"uptime_url\" AND metric.label.check_id=\"${google_monitoring_uptime_check_config.health[each.key].uptime_check_id}\""
      comparison      = "COMPARISON_GT"
      threshold_value = 1
      duration        = "600s"
      aggregations {
        alignment_period     = "300s"
        per_series_aligner   = "ALIGN_NEXT_OLDER"
        cross_series_reducer = "REDUCE_COUNT_FALSE"
        group_by_fields      = ["resource.label.project_id"]
      }
      trigger {
        count = 1
      }
    }
  }

  notification_channels = [google_monitoring_notification_channel.admin_email.id]

  documentation {
    content   = "The ON-SET ${each.value.name} check is failing. Check ${each.value.where}."
    mime_type = "text/markdown"
  }
}

# A cron job whose final attempt failed (non-2xx or deadline). At most one email per hour.
resource "google_monitoring_alert_policy" "cron_failed" {
  display_name = "Cloud Scheduler cron job failed"
  combiner     = "OR"

  conditions {
    display_name = "Scheduler attempt failed"
    condition_matched_log {
      filter = "resource.type=\"cloud_scheduler_job\" AND severity>=ERROR"
      label_extractors = {
        job = "EXTRACT(resource.labels.job_id)"
      }
    }
  }

  alert_strategy {
    notification_rate_limit {
      period = "3600s"
    }
    auto_close = "86400s"
  }

  notification_channels = [google_monitoring_notification_channel.admin_email.id]

  documentation {
    content   = "A cron job failed. Cloud Scheduler > the job > logs, then Cloud Run logs for /v1/internal/cron/<job>. Re-run by hand with `gcloud scheduler jobs run cron-<job> --location ${var.region}`."
    mime_type = "text/markdown"
  }

  depends_on = [google_project_service.monitoring]
}
