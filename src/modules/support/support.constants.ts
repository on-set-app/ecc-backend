import { SUPPORT_REQUESTS_PER_DAY, SUPPORT_REQUESTS_PER_HOUR } from "@shared";

import {
  DAY_MS,
  HOUR_MS,
  type StoredRateWindow,
} from "../../common/rate-limit/stored-rate-limit";

// UX phase B8 (docs/ux-phase/B8-settings.md): support requests.

/** Per account, over the stored requests: 3 in any hour, 10 in any day. */
export const SUPPORT_REQUEST_LIMITS: readonly StoredRateWindow[] = [
  { limit: SUPPORT_REQUESTS_PER_HOUR, windowMs: HOUR_MS },
  { limit: SUPPORT_REQUESTS_PER_DAY, windowMs: DAY_MS },
];

/** AuditLog rows the support admin routes write. */
export const SUPPORT_AUDIT_ACTIONS = {
  RESOLVE: "admin.support_request_resolve",
} as const;

/** AuditLog.subjectType for a support request. */
export const SUPPORT_REQUEST_AUDIT_SUBJECT = "support_request";
