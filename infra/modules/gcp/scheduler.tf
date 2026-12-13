# The API's @Cron jobs move to Cloud Scheduler: with min 0 instances and request-only CPU,
# in-process timers never fire. Each job POSTs /v1/internal/cron/<name> with a Google OIDC
# token signed for the scheduler-invoker account; the API verifies the token (audience =
# the run.app URL, email = this account) and runs the sweep before answering.
#
# Schedules are the constants in src (UTC, the container's time zone). Keep both in step:
#   grep -rn "_CRON = " src

locals {
  cron_jobs = {
    "shoot-reminder"               = { schedule = "5 * * * *", source = "SHOOT_REMINDER_CRON (schedule.cron.ts)" }
    "shoot-day"                    = { schedule = "10 * * * *", source = "SHOOT_DAY_CRON (schedule.cron.ts)" }
    "rating-reminder"              = { schedule = "15 * * * *", source = "RATING_REMINDER_CRON (schedule.cron.ts)" }
    "verification-retention"       = { schedule = "20 * * * *", source = "VERIFICATION_RETENTION_CRON (verification-retention.cron.ts)" }
    "project-apply-deadline"       = { schedule = "35 * * * *", source = "PROJECT_DEADLINE_CRON (project-deadline.cron.ts)" }
    "saved-role-deadline"          = { schedule = "50 * * * *", source = "SAVED_ROLE_DEADLINE_CRON (saved-role-deadline.cron.ts)" }
    "booking-auto-complete"        = { schedule = "0 3 * * *", source = "BOOKING_AUTO_COMPLETE_CRON (booking.constants.ts)" }
    "tape-retention"               = { schedule = "0 4 * * *", source = "TAPE_RETENTION_CRON (tape.service.ts)" }
    "saved-search-instant"         = { schedule = "*/15 * * * *", source = "SAVED_SEARCH_INSTANT_CRON (saved-search.constants.ts)" }
    "saved-search-daily"           = { schedule = "0 7 * * *", source = "SAVED_SEARCH_DAILY_CRON (saved-search.constants.ts)" }
    "producer-verification-expiry" = { schedule = "25 * * * *", source = "PRODUCER_VERIFICATION_EXPIRY_CRON (producer-verification-expiry.cron.ts)" }
    "auth-rate-limit-sweep"        = { schedule = "55 * * * *", source = "AUTH_RATE_LIMIT_SWEEP_CRON (auth-rate-limit-sweep.cron.ts)" }
  }
}

resource "google_service_account" "scheduler_invoker" {
  account_id   = "scheduler-invoker"
  display_name = "Cloud Scheduler -> /v1/internal/cron/*"
}

# Lets the account call the service even if it is ever made private (ingress stays public today).
resource "google_cloud_run_v2_service_iam_member" "scheduler_invoker" {
  name     = google_cloud_run_v2_service.api.name
  location = var.region
  role     = "roles/run.invoker"
  member   = "serviceAccount:${google_service_account.scheduler_invoker.email}"
}

resource "google_cloud_scheduler_job" "cron" {
  for_each = local.cron_jobs

  name             = "cron-${each.key}"
  description      = "Was @Cron ${each.value.source}"
  region           = var.region
  schedule         = each.value.schedule
  time_zone        = "Etc/UTC"
  attempt_deadline = "320s" # a little over the Cloud Run request timeout
  paused           = var.cron_jobs_paused

  # The sweeps are idempotent (they select rows still due), so one retry is safe.
  retry_config {
    retry_count          = 1
    min_backoff_duration = "60s"
    max_backoff_duration = "300s"
  }

  http_target {
    http_method = "POST"
    uri         = "${google_cloud_run_v2_service.api.uri}/v1/internal/cron/${each.key}"

    oidc_token {
      service_account_email = google_service_account.scheduler_invoker.email
      audience              = google_cloud_run_v2_service.api.uri
    }
  }

  depends_on = [google_project_service.this]
}
