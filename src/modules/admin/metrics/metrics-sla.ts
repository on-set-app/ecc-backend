import {
  ADMIN_QUEUE_SLA_HOURS,
  URGENT_REPORT_SLA_HOURS,
  type AdminQueueKey,
} from "@shared";

const MS_PER_HOUR = 3_600_000;
const URGENT_PRIORITY = "URGENT";

export type WaitState = "overdue" | "atRisk" | "ok";

/** The SLA an item waits against; URGENT reports have their own. */
export function slaHoursFor(queue: AdminQueueKey, priority?: string): number {
  if (queue === "reports" && priority === URGENT_PRIORITY) {
    return URGENT_REPORT_SLA_HOURS;
  }
  return ADMIN_QUEUE_SLA_HOURS[queue];
}

/**
 * Items that entered the queue before `overdueBefore` have waited longer
 * than the SLA; before `atRiskBefore` (and not overdue), more than half.
 */
export function slaCutoffs(
  now: Date,
  slaHours: number,
): { overdueBefore: Date; atRiskBefore: Date } {
  const slaMs = slaHours * MS_PER_HOUR;
  return {
    overdueBefore: new Date(now.getTime() - slaMs),
    atRiskBefore: new Date(now.getTime() - slaMs / 2),
  };
}

/** Overdue = waited > SLA; at risk = waited > SLA/2 and not overdue. */
export function waitState(since: Date, now: Date, slaHours: number): WaitState {
  const { overdueBefore, atRiskBefore } = slaCutoffs(now, slaHours);
  if (since < overdueBefore) return "overdue";
  if (since < atRiskBefore) return "atRisk";
  return "ok";
}
