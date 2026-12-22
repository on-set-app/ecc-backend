import { Injectable } from "@nestjs/common";
import type { AccountPlan } from "@prisma/client";

import { PrismaService } from "../../infra/prisma/prisma.service";
import {
  recordActionConsents,
  type ConsentWrite,
} from "../consent/consent-write";

export interface PlanRow {
  readonly plan: AccountPlan;
  readonly planChangedAt: Date | null;
}

@Injectable()
export class PlanRepository {
  constructor(private readonly prisma: PrismaService) {}

  find(userId: string): Promise<PlanRow | null> {
    return this.prisma.user.findUnique({
      where: { id: userId },
      select: { plan: true, planChangedAt: true },
    });
  }

  /**
   * Move the account to `plan`, in one transaction behind a row lock on the
   * user, so one account's calls run one after another and each history row
   * names the plan it really left. Asking for the current plan writes
   * nothing (no history, no tick). A change writes the plan, its time, a
   * PlanChange row and the confirmation tick (B5) with that row as context.
   * The time is the database clock read after the lock, so one account's
   * change times never run backwards, whichever server instance made them.
   * Null when the user row is gone.
   */
  change(
    userId: string,
    plan: AccountPlan,
    consents: ConsentWrite,
  ): Promise<PlanRow | null> {
    return this.prisma.$transaction(async (tx) => {
      const [current] = await tx.$queryRaw<PlanRow[]>`
        SELECT "plan", "planChangedAt" FROM "User"
        WHERE "id" = ${userId}
        FOR NO KEY UPDATE`;
      if (!current) return null;
      if (current.plan === plan) return current;

      const [{ now }] = await tx.$queryRaw<[{ now: Date }]>`
        SELECT clock_timestamp() AS "now"`;
      const updated = await tx.user.update({
        where: { id: userId },
        data: { plan, planChangedAt: now },
        select: { plan: true, planChangedAt: true },
      });
      const change = await tx.planChange.create({
        data: { userId, fromPlan: current.plan, toPlan: plan, createdAt: now },
      });
      await recordActionConsents(tx, consents, {
        type: "PLAN_CHANGE",
        id: change.id,
      });
      return updated;
    });
  }
}
