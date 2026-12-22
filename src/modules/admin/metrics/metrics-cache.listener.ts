import { Injectable } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";

import {
  ADMIN_DECISION_ACTIONS,
  Events,
  type AuditLoggedPayload,
} from "@shared";

import { MODERATION_AUDIT_ACTIONS } from "../../moderation/moderation.constants";
import { SUPPORT_AUDIT_ACTIONS } from "../../support/support.constants";

import { MetricsCache } from "./metrics-cache";

/** Audit actions after which a cached queue count or feed page is stale. */
const QUEUE_CHANGING_ACTIONS: ReadonlySet<string> = new Set([
  ...Object.keys(ADMIN_DECISION_ACTIONS),
  // Not a decision, but the reports queue preview shows "in review".
  MODERATION_AUDIT_ACTIONS.REPORT_REVIEWING,
  // UX phase B8: the open support count rides on the queues answer.
  SUPPORT_AUDIT_ACTIONS.RESOLVE,
]);

/**
 * Clears the metrics cache the moment an operator decides, so the queue
 * refetch the admin app does after approve/reject/resolve shows the new
 * count instead of a value up to 10 s old. Listens to AuditService's event,
 * so the audit writer stays unaware of the metrics module.
 */
@Injectable()
export class MetricsCacheListener {
  constructor(private readonly cache: MetricsCache) {}

  @OnEvent(Events.AuditLogged)
  onAuditLogged(payload: AuditLoggedPayload): void {
    if (QUEUE_CHANGING_ACTIONS.has(payload.action)) this.cache.clear();
  }
}
