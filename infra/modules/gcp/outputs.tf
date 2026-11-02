output "artifact_registry" {
  value = "${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.images.repository_id}"
}

output "ci_deployer_email" {
  value = google_service_account.ci_deployer.email
}

output "api_runtime_email" {
  value = google_service_account.api_runtime.email
}

output "scheduler_invoker_email" {
  value = google_service_account.scheduler_invoker.email
}

output "workload_identity_provider" {
  value = google_iam_workload_identity_pool_provider.github.name
}

output "drift_reader_email" {
  value = google_service_account.drift_reader.email
}

output "api_url" {
  value = google_cloud_run_v2_service.api.uri
}
