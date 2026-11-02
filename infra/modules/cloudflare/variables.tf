variable "account_id" { type = string }
variable "domain" { type = string }
variable "env" { type = string }

variable "support_forward_to" {
  description = "Verified Email Routing destination that receives support@ (the founders' inbox)."
  type        = string
}

variable "resend_dkim_public_key" {
  description = "p=... value of Resend's DKIM TXT record; null skips the Resend records."
  type        = string
  default     = null
}
