# Daily drift check (.github/workflows/drift.yml): a read-only `tofu plan` as this account.
# Read access only; it cannot change anything, and only workflows on main can use it.

resource "google_service_account" "drift_reader" {
  account_id   = "ci-drift-reader"
  display_name = "CI drift check (read-only tofu plan)"
}

resource "google_service_account_iam_member" "drift_wif" {
  service_account_id = google_service_account.drift_reader.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github.name}/attribute.ref/refs/heads/main"
}

resource "google_project_iam_member" "drift_roles" {
  for_each = toset([
    "roles/viewer",                            # every resource's settings
    "roles/iam.securityReviewer",              # IAM policies (bindings the plan compares)
    "roles/serviceusage.serviceUsageConsumer", # the provider bills API calls to this project
  ])
  project = var.project_id
  role    = each.value
  member  = "serviceAccount:${google_service_account.drift_reader.email}"
}

# The budget lives on the billing account, not the project.
resource "google_billing_account_iam_member" "drift_budget_viewer" {
  billing_account_id = var.billing_account_id
  role               = "roles/billing.viewer"
  member             = "serviceAccount:${google_service_account.drift_reader.email}"
}

# Reads the state; the plan runs with -lock=false, so it never writes a lock file.
resource "google_storage_bucket_iam_member" "drift_state_reader" {
  bucket = var.state_bucket
  role   = "roles/storage.objectViewer"
  member = "serviceAccount:${google_service_account.drift_reader.email}"
}
