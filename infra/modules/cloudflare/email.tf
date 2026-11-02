# Login email (email + OTP) is sent by Resend (EU region) as no-reply@<domain>.
# Receiving stays with Cloudflare Email Routing (admin@, help@), so Resend's receive MX is not added.
# The DKIM key is per domain and only known after adding the domain in Resend, so these
# records wait for var.resend_dkim_public_key. Check every value against the Resend
# dashboard before applying: the rsend/send targets below are Resend's EU (euw1) ones, as
# on souvie.app.

locals {
  resend_enabled = var.resend_dkim_public_key != null
}

resource "cloudflare_dns_record" "resend_dkim" {
  count   = local.resend_enabled ? 1 : 0
  zone_id = data.cloudflare_zone.this.zone_id
  name    = "resend._domainkey.${var.domain}"
  type    = "TXT"
  content = "\"p=${coalesce(var.resend_dkim_public_key, "unset")}\""
  ttl     = 1
}

resource "cloudflare_dns_record" "resend_rsend" {
  count   = local.resend_enabled ? 1 : 0
  zone_id = data.cloudflare_zone.this.zone_id
  name    = "rsend.${var.domain}"
  type    = "CNAME"
  content = "rsend-euw1.forge.rmta.net"
  proxied = false
  ttl     = 1
}

resource "cloudflare_dns_record" "resend_send" {
  count   = local.resend_enabled ? 1 : 0
  zone_id = data.cloudflare_zone.this.zone_id
  name    = "send.${var.domain}"
  type    = "CNAME"
  content = "send.forge.rmta.net"
  proxied = false
  ttl     = 1
}

# p=none with reports to admin@ to start; raise to quarantine once Resend mail is clean.
resource "cloudflare_dns_record" "dmarc" {
  zone_id = data.cloudflare_zone.this.zone_id
  name    = "_dmarc.${var.domain}"
  type    = "TXT"
  content = "\"v=DMARC1; p=none; rua=mailto:admin@${var.domain}\""
  ttl     = 1
}

# support@ is SUPPORT_CONTACT_EMAIL (the appeal route shown to suspended users) and the
# reply-to of login emails. Needs Email Routing enabled on the zone (dashboard, once) and a
# verified destination; the founders' Gmail is already verified on this account (souvie.app).
resource "cloudflare_email_routing_rule" "support" {
  zone_id = data.cloudflare_zone.this.zone_id
  name    = "support@ to founders"
  enabled = true
  matchers = [{
    type  = "literal"
    field = "to"
    value = "support@${var.domain}"
  }]
  actions = [{
    type  = "forward"
    value = [var.support_forward_to]
  }]
}
