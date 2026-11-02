output "dsns" {
  description = "Public DSNs (safe to ship in the app), one per project"
  value       = { for k, v in data.sentry_key.this : k => v.dsn.public }
  sensitive   = true
}
