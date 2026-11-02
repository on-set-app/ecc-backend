data "cloudflare_zone" "this" {
  filter = {
    name = var.domain
  }
}

locals {
  # No EU jurisdiction (unlike Souvie): the API builds the default endpoint
  # https://<account>.r2.cloudflarestorage.com, and an EU bucket is only reachable at
  # <account>.eu.r2.cloudflarestorage.com. The location hint still keeps data in Western Europe.
  location   = "weur"
  media_host = "media.${var.domain}"
}

# One bucket, as the API expects today (R2_BUCKET). Public objects (talent photos, covers,
# logos) are served at media.<domain>; private ones (private/identity/*, talent/*/tape/*)
# are refused there by the WAF rule in waf.tf and only read through presigned GET URLs.
resource "cloudflare_r2_bucket" "media" {
  account_id = var.account_id
  name       = "on-set-media-${var.env}"
  location   = local.location
}

resource "cloudflare_r2_bucket" "backups" {
  account_id = var.account_id
  name       = "on-set-backups-${var.env}"
  location   = local.location
}

resource "cloudflare_r2_bucket_lifecycle" "backups" {
  account_id  = var.account_id
  bucket_name = cloudflare_r2_bucket.backups.name
  rules = [{
    id         = "expire-after-35-days"
    enabled    = true
    conditions = { prefix = "" }
    delete_objects_transition = {
      condition = {
        type    = "Age"
        max_age = 35 * 24 * 60 * 60
      }
    }
  }]
}

# Public read domain for the media bucket. Cloudflare creates the DNS record itself.
resource "cloudflare_r2_custom_domain" "media" {
  account_id  = var.account_id
  bucket_name = cloudflare_r2_bucket.media.name
  domain      = local.media_host
  zone_id     = data.cloudflare_zone.this.zone_id
  enabled     = true
  min_tls     = "1.2"
}

# Phones upload with signed PUT URLs (native code, no CORS). The admin back office reads
# identity documents and tapes in the browser through presigned GET URLs.
resource "cloudflare_r2_bucket_cors" "media" {
  account_id  = var.account_id
  bucket_name = cloudflare_r2_bucket.media.name
  rules = [{
    allowed = {
      methods = ["PUT", "GET", "HEAD"]
      origins = ["https://admin.${var.domain}"]
      headers = ["content-type", "content-length", "x-amz-*"]
    }
    max_age_seconds = 3600
  }]
}

resource "cloudflare_zone_setting" "ssl" {
  zone_id    = data.cloudflare_zone.this.zone_id
  setting_id = "ssl"
  value      = "strict"
}

resource "cloudflare_zone_setting" "always_https" {
  zone_id    = data.cloudflare_zone.this.zone_id
  setting_id = "always_use_https"
  value      = "on"
}

resource "cloudflare_zone_setting" "min_tls" {
  zone_id    = data.cloudflare_zone.this.zone_id
  setting_id = "min_tls_version"
  value      = "1.2"
}

# Email Routing records (MX, SPF, DKIM for admin@) are managed by Cloudflare Email Routing itself.
# api. and admin. are Worker custom domains: wrangler creates their DNS records on deploy
# (infra/workers/api-proxy/wrangler.jsonc, ecc-admin's wrangler.jsonc), as Souvie does for join.
