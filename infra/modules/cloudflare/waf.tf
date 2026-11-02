# The media bucket mixes public and private objects (the API uses one bucket). The public
# domain must never serve the private prefixes, even to someone holding a key:
#   private/identity/<user>/...   identity documents   (VERIFICATION_DOC_KEY_PREFIX)
#   talent/<id>/tape/...          self-tapes           (TAPE_KEY_SEGMENT)
# Those are read only through short-lived presigned URLs on the R2 S3 endpoint, which this
# zone rule does not touch. Free plan: custom rules, no regex, so path prefix + contains.
# Replace with a second, private bucket when the API supports one (docs/infra.md).

resource "cloudflare_ruleset" "zone_custom_firewall" {
  zone_id     = data.cloudflare_zone.this.zone_id
  name        = "Zone custom rules"
  description = "WAF custom rules for ${var.domain}"
  kind        = "zone"
  phase       = "http_request_firewall_custom"

  rules = [{
    ref         = "media_private_prefixes"
    description = "Block private media prefixes on ${local.media_host}"
    expression  = "(http.host eq \"${local.media_host}\" and (starts_with(http.request.uri.path, \"/private/\") or http.request.uri.path contains \"/tape/\"))"
    action      = "block"
    enabled     = true
  }]
}
