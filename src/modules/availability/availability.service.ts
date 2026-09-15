import { Injectable } from "@nestjs/common";

import {
  toPlatformDay,
  UNAVAILABLE_DAYS_MAX_RANGE_DAYS,
  UNAVAILABLE_DAY_HORIZON_DAYS,
  type MutateUnavailableDaysInput,
  type UnavailableDaysResult,
} from "@shared";

import { NotFoundError, ValidationError } from "../../common/errors/app-error";
import { TalentRepository } from "../talent/talent.repository";

import { AvailabilityRepository } from "./availability.repository";

// =============================================================================
// AvailabilityService — ON-SET Phase 8.
// -----------------------------------------------------------------------------
// The talent's own calendar: which days they have marked themselves
// unavailable. Small surface, but it feeds conflict detection, so the
// validation here is what stops a typo from silently making someone look
// booked for a decade.
// =============================================================================

/** Whole days between two `YYYY-MM-DD` strings, inclusive of both ends. */
function daysBetween(from: string, to: string): number {
  const ms = Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`);
  return Math.round(ms / 86_400_000) + 1;
}

@Injectable()
export class AvailabilityService {
  constructor(
    private readonly repo: AvailabilityRepository,
    private readonly talents: TalentRepository,
  ) {}

  private async requireTalentId(userId: string): Promise<string> {
    const talent = await this.talents.findByUserId(userId);
    if (!talent) throw new NotFoundError("Talent profile not found");
    return talent.id;
  }

  async listDays(
    userId: string,
    from: string,
    to: string,
  ): Promise<UnavailableDaysResult> {
    if (to < from) {
      throw new ValidationError("`to` must be on or after `from`");
    }
    const span = daysBetween(from, to);
    if (span > UNAVAILABLE_DAYS_MAX_RANGE_DAYS) {
      throw new ValidationError(
        `Range spans ${span} days; the maximum is ${UNAVAILABLE_DAYS_MAX_RANGE_DAYS}`,
      );
    }
    const talentId = await this.requireTalentId(userId);
    return { days: await this.repo.listDaysInRange(talentId, from, to) };
  }

  /**
   * Block days. Idempotent — re-blocking an already-blocked day succeeds.
   *
   * Additive, never a replace: a client rendering September must not be able
   * to wipe October by omitting it.
   */
  async blockDays(
    userId: string,
    input: MutateUnavailableDaysInput,
    now: Date = new Date(),
  ): Promise<UnavailableDaysResult> {
    const days = this.assertBlockable(input.days, now);
    const talentId = await this.requireTalentId(userId);
    await this.repo.blockDays(talentId, days);
    return { days: [...days].sort() };
  }

  /** Unblock days. Idempotent — unblocking a free day is a no-op, not a 404. */
  async unblockDays(
    userId: string,
    input: MutateUnavailableDaysInput,
  ): Promise<UnavailableDaysResult> {
    // Deliberately NOT bounded by the horizon or the past. Whatever rule was
    // in force when a day was blocked, the talent must always be able to
    // take it back — a row that can be created but never removed is a trap.
    const days = [...new Set(input.days)].sort();
    const talentId = await this.requireTalentId(userId);
    await this.repo.unblockDays(talentId, days);
    return { days };
  }

  /**
   * Reject days that cannot mean anything, loudly rather than silently.
   *
   * Past days are refused instead of dropped: blocking yesterday changes
   * nothing (conflict detection only reads from today forward), so accepting
   * it would write rows that do nothing while telling the user it worked.
   * The calendar UI does not offer past days, so this fires on a client bug
   * or a hand-made request, and both deserve to hear about it.
   */
  private assertBlockable(days: readonly string[], now: Date): string[] {
    const today = toPlatformDay(now);
    const horizon = addDays(today, UNAVAILABLE_DAY_HORIZON_DAYS);

    for (const day of days) {
      if (day < today) {
        throw new ValidationError(`Cannot block a past day (${day})`);
      }
      if (day > horizon) {
        throw new ValidationError(
          `Cannot block further than ${UNAVAILABLE_DAY_HORIZON_DAYS} days ahead (${day})`,
        );
      }
    }
    return [...new Set(days)].sort();
  }
}

/** `YYYY-MM-DD` plus N days. Calendar arithmetic; the UTC here is not a timezone. */
function addDays(day: string, count: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const shifted = new Date(Date.UTC(y, m - 1, d + count));
  return shifted.toISOString().slice(0, 10);
}
