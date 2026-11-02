# Records created by hand on 2026-11-02 so Resend could verify on-set.app before the first
# apply. These blocks adopt them into state instead of failing on duplicates; they can be
# deleted after that apply.
import {
  to = module.cloudflare.cloudflare_dns_record.resend_dkim[0]
  id = "dd96f5daa178bd27b7032df9def6fd3a/175d1e545ebe741134410248f40633fd"
}

import {
  to = module.cloudflare.cloudflare_dns_record.resend_rsend[0]
  id = "dd96f5daa178bd27b7032df9def6fd3a/934860bd1e0a569cdbeb5285d235f3b8"
}

import {
  to = module.cloudflare.cloudflare_dns_record.resend_send[0]
  id = "dd96f5daa178bd27b7032df9def6fd3a/d7346ccf7b7949968f8d68f5afb8e60f"
}
