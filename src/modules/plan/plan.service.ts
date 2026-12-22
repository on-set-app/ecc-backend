import { Injectable } from "@nestjs/common";

import { ErrorCodes, type PlanView, type SetPlanInput } from "@shared";

import { AppError, NotFoundError } from "../../common/errors/app-error";
import { consentWrite } from "../consent/consent-write";

import { PlanRepository, type PlanRow } from "./plan.repository";

// =============================================================================
// Plans (UX phase B4, docs/ux-phase/B4-plans.md). FREE or PRO per talent and
// producer account. No payment, and nothing in the API reads the plan to
// allow or refuse anything: it is stored and returned only.
// Since 2026-12-22 an account cannot make itself PRO: PRO will come only from
// a confirmed app-store purchase (RevenueCat, not built yet), which will use
// the same locked write (PlanRepository.change). PUT /v1/me/plan still takes
// FREE, so an account that switched itself to PRO earlier can go back.
// =============================================================================

/** 403: an account asked for PRO itself; only the store will grant it. */
export class PlanProStoreOnlyError extends AppError {
  readonly code = ErrorCodes.PLAN_PRO_STORE_ONLY;
  readonly status = 403;

  constructor() {
    super(
      "PRO isn't available here",
      "PRO can't be switched on from the account. It will be offered as an in-app purchase.",
    );
  }
}
@Injectable()
export class PlanService {
  constructor(private readonly repo: PlanRepository) {}

  async get(userId: string): Promise<PlanView> {
    const row = await this.repo.find(userId);
    if (!row) throw new NotFoundError("User not found");
    return toPlanView(row);
  }

  async set(userId: string, input: SetPlanInput): Promise<PlanView> {
    // Refused whatever the current plan, before anything is read or written.
    if (input.plan === "PRO") throw new PlanProStoreOnlyError();
    const row = await this.repo.change(
      userId,
      input.plan,
      consentWrite(userId, input.consents),
    );
    if (!row) throw new NotFoundError("User not found");
    return toPlanView(row);
  }
}

export function toPlanView(row: PlanRow): PlanView {
  return {
    plan: row.plan,
    planChangedAt: row.planChangedAt?.toISOString() ?? null,
  };
}
