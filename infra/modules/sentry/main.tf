locals {
  # One project per runtime. default_rules adds Sentry's "new issue" email alert.
  projects = {
    api    = "node-nestjs"
    mobile = "react-native"
    admin  = "javascript-nextjs"
  }
}

data "sentry_team" "this" {
  organization = var.organization
  slug         = var.team
}

resource "sentry_project" "this" {
  for_each      = local.projects
  organization  = var.organization
  teams         = [data.sentry_team.this.slug]
  name          = each.key
  slug          = each.key
  platform      = each.value
  default_rules = true
}

data "sentry_key" "this" {
  for_each     = sentry_project.this
  organization = var.organization
  project      = each.value.slug
  first        = true
}
