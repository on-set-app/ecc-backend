terraform {
  required_version = ">= 1.10"

  # State lives in a private, versioned GCS bucket made by hand in on-set-prod
  # (docs/infra.md, "Bootstrap"). Same approach as Souvie: native locking, no extra keys.
  backend "gcs" {
    bucket = "on-set-prod-tfstate"
    prefix = "prod"
  }

  # Same pins as Souvie's infra/envs/prod, so both repos move together.
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "8.8.1"
    }
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "5.28.1"
    }
    sentry = {
      source  = "jianyuan/sentry"
      version = "0.15.8"
    }
  }
}

provider "google" {
  project               = var.gcp_project_id
  region                = var.gcp_region
  billing_project       = var.gcp_project_id
  user_project_override = true
}

# Reads CLOUDFLARE_API_TOKEN from the environment (~/.config/on-set/secrets.env locally, a CI secret).
provider "cloudflare" {}

# EU data region. Reads SENTRY_AUTH_TOKEN from the environment.
provider "sentry" {
  base_url = "https://de.sentry.io/api/"
}
