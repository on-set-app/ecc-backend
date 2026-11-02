variable "project_id" { type = string }
variable "region" { type = string }
variable "env" { type = string }
variable "github_repository" { type = string }
variable "billing_account_id" { type = string }

variable "state_bucket" {
  description = "GCS bucket holding OpenTofu state (made by hand)"
  type        = string
}

variable "alert_email" { type = string }

variable "api_host" {
  description = "Public API host (the api-proxy Worker), e.g. api.on-set.app"
  type        = string
}

variable "admin_host" {
  description = "Back office host (OpenNext Worker), e.g. admin.on-set.app"
  type        = string
}

variable "cron_jobs_paused" {
  description = "Create the Cloud Scheduler jobs paused (until the API serves /v1/internal/cron/*)"
  type        = bool
}
