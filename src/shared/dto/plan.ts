import { z } from "zod";

import { AccountPlanValues } from "../enums";

import { actionConsentsInput } from "./consent";

// =============================================================================
// Plans (UX phase B4, docs/ux-phase/B4-plans.md).
// -----------------------------------------------------------------------------
// Every talent and producer account is FREE or PRO. Nothing is charged or
// bought, and no feature depends on the plan yet. Since 2026-12-22 the app
// can only move an account to FREE with PUT /v1/me/plan; asking for PRO is
// 403 PLAN_PRO_STORE_ONLY (PRO will come from a confirmed store purchase).
// The plan confirmation tick (B5) rides the same call.
// =============================================================================

/**
 * `PUT /v1/me/plan`. The schema still takes both values, so old builds get a
 * clear 403 for PRO rather than a validation error. Asking for the current
 * plan (FREE) is a no-op 200.
 */
export const SetPlanInput = z.object({
  plan: z.enum(AccountPlanValues),
  consents: actionConsentsInput("PLAN_CHANGE").optional(),
});
export type SetPlanInput = z.infer<typeof SetPlanInput>;

/** `GET /v1/me/plan` and the answer to `PUT /v1/me/plan`. */
export const PlanView = z.object({
  plan: z.enum(AccountPlanValues),
  // ISO time of the last change; null if the plan never changed.
  planChangedAt: z.string().nullable(),
});
export type PlanView = z.infer<typeof PlanView>;
