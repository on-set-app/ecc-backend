locals {
  env = "prod"
}

module "gcp" {
  source             = "../../modules/gcp"
  project_id         = var.gcp_project_id
  region             = var.gcp_region
  env                = local.env
  github_repository  = var.github_repository
  billing_account_id = var.billing_account_id
  state_bucket       = "on-set-prod-tfstate"
  alert_email        = "admin@${var.domain}"
  api_host           = "api.${var.domain}"
  admin_host         = "admin.${var.domain}"
  cron_jobs_paused   = var.cron_jobs_paused
}

module "cloudflare" {
  source     = "../../modules/cloudflare"
  account_id = var.cloudflare_account_id
  domain     = var.domain
  env        = local.env

  support_forward_to     = "mariosobhy0123@gmail.com"
  resend_dkim_public_key = var.resend_dkim_public_key
}

module "sentry" {
  source       = "../../modules/sentry"
  organization = var.sentry_organization
  team         = var.sentry_team
}
