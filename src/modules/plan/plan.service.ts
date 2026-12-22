import { Injectable } from "@nestjs/common";

import type { PlanView, SetPlanInput } from "@shared";

import { NotFoundError } from "../../common/errors/app-error";
import { consentWrite } from "../consent/consent-write";

import { PlanRepository, type PlanRow } from "./plan.repository";

// =============================================================================
// Plans (UX phase B4, docs/ux-phase/B4-plans.md). FREE or PRO per talent and
// producer account, set from the app. No payment, and nothing in the API
// reads the plan to allow or refuse anything: it is stored and returned only.
// =============================================================================
@Injectable()
export class PlanService {
  constructor(private readonly repo: PlanRepository) {}

  async get(userId: string): Promise<PlanView> {
    const row = await this.repo.find(userId);
    if (!row) throw new NotFoundError("User not found");
    return toPlanView(row);
  }

  async set(userId: string, input: SetPlanInput): Promise<PlanView> {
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
