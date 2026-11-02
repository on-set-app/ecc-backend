output "artifact_registry" {
  value = module.gcp.artifact_registry
}

output "ci_deployer_service_account" {
  value = module.gcp.ci_deployer_email
}

output "drift_reader_service_account" {
  value = module.gcp.drift_reader_email
}

output "scheduler_invoker_service_account" {
  description = "Email the API must accept in the OIDC token on /v1/internal/cron/* (CRON_INVOKER_EMAIL)"
  value       = module.gcp.scheduler_invoker_email
}

output "workload_identity_provider" {
  value = module.gcp.workload_identity_provider
}

output "api_run_url" {
  description = "Cloud Run URL; the api-proxy Worker's ORIGIN and the cron jobs' target"
  value       = module.gcp.api_url
}

output "r2_buckets" {
  value = module.cloudflare.r2_buckets
}

output "media_base_url" {
  description = "R2_PUBLIC_BASE_URL"
  value       = module.cloudflare.media_base_url
}

output "sentry_dsns" {
  value     = module.sentry.dsns
  sensitive = true
}
