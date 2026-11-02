variable "gcp_project_id" {
  type    = string
  default = "on-set-prod"
}

variable "gcp_region" {
  type    = string
  default = "europe-west3"
}

# Same Cloudflare account as souvie.app (Souvie infra/envs/prod/variables.tf).
variable "cloudflare_account_id" {
  type    = string
  default = "0ea4043f28dd0355d2a7bba7472611ff"
}

variable "domain" {
  type    = string
  default = "on-set.app"
}

variable "github_repository" {
  description = "owner/repo allowed to deploy through Workload Identity Federation"
  type        = string
  default     = "on-set-app/ecc-backend"
}

# Same billing account as souvie-prod.
variable "billing_account_id" {
  type    = string
  default = "014559-04B78C-0C7C9D"
}

variable "sentry_organization" {
  description = "Sentry org slug (EU region). Made by hand; see docs/infra.md."
  type        = string
  default     = "on-set"
}

variable "sentry_team" {
  type    = string
  default = "on-set"
}

# Resend shows this key after the domain is added (Domains > on-set.app > DKIM TXT).
# Null until then: the Resend DNS records are skipped.
variable "resend_dkim_public_key" {
  description = "The p=... value of Resend's resend._domainkey TXT record for on-set.app"
  type        = string
  default     = null
}

# The backend's /v1/internal/cron/* endpoints do not exist yet (docs/infra.md, "Backend
# changes"). Jobs are created paused; flip this to false in the apply that follows that deploy.
variable "cron_jobs_paused" {
  type    = bool
  default = true
}
