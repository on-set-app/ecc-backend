output "zone_id" {
  value = data.cloudflare_zone.this.zone_id
}

output "r2_buckets" {
  value = {
    media   = cloudflare_r2_bucket.media.name
    backups = cloudflare_r2_bucket.backups.name
  }
}

output "media_base_url" {
  value = "https://${local.media_host}"
}
