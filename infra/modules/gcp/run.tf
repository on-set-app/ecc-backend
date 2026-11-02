# Cloud Run service for the API: scales to zero, at most 3 instances.
# OpenTofu owns the shape; CI (deploy.yml) rolls out images, env vars and secrets,
# so those are ignored here (same split as Souvie).

locals {
  placeholder_image = "us-docker.pkg.dev/cloudrun/container/hello"
}

resource "google_cloud_run_v2_service" "api" {
  name                = "api"
  location            = var.region
  ingress             = "INGRESS_TRAFFIC_ALL"
  deletion_protection = true

  template {
    service_account = google_service_account.api_runtime.email
    # Prisma's pool is per instance: keep connection_limit in DATABASE_URL at ~10 so
    # 3 instances stay well under the Supabase pooler's client limit.
    max_instance_request_concurrency = 40
    # Cron sweeps run inside the Cloud Scheduler request (CPU is only allocated
    # during requests), so the slowest sweep must finish inside this.
    timeout = "300s"

    scaling {
      min_instance_count = 0
      max_instance_count = 3
    }

    containers {
      image = local.placeholder_image

      resources {
        limits = {
          cpu    = "1"
          memory = "512Mi"
        }
        # Request-based billing: no CPU (and no charge) between requests.
        cpu_idle          = true
        startup_cpu_boost = true
      }

      env {
        name  = "NODE_ENV"
        value = "production"
      }

      startup_probe {
        http_get {
          path = "/v1/health/live"
        }
        period_seconds    = 2
        failure_threshold = 15
      }
    }
  }

  lifecycle {
    ignore_changes = [
      template[0].containers[0].image,
      template[0].containers[0].env,
      template[0].containers[0].command,
      template[0].containers[0].args,
      template[0].revision,
      template[0].labels,
      traffic,
      client,
      client_version,
    ]
  }

  depends_on = [google_project_service.this]
}

# Public API: every /v1 route checks the app's own JWT; /v1/internal/cron/* checks a
# Google OIDC token from the scheduler account (docs/infra.md).
resource "google_cloud_run_v2_service_iam_member" "public" {
  name     = google_cloud_run_v2_service.api.name
  location = var.region
  role     = "roles/run.invoker"
  member   = "allUsers"
}

# `prisma migrate deploy` runs as a Cloud Run job (deploy.yml creates and executes it as
# api-runtime) before each rollout, instead of at every container start.
