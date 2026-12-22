import { z } from "zod";

import { AccountPlanValues } from "../enums";

import { actionConsentsInput } from "./consent";

// =============================================================================
// Plans (UX phase B4, docs/ux-phase/B4-plans.md).
// -----------------------------------------------------------------------------
// Every talent and producer account is FREE or PRO. The app sets it with
// PUT /v1/me/plan; nothing is charged or bought, and in this step no feature
// depends on the plan. The plan confirmation tick (B5) rides the same call.
// =============================================================================

/** `PUT /v1/me/plan`. Asking for the current plan is a no-op 200. */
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
