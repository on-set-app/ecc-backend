import { Injectable, Logger } from "@nestjs/common";

import {
  ageFromDob,
  NotificationSubjectTypes,
  NotificationTypes,
  SavedSearchFilters,
  savedSearchActionRoute,
  TALENT_MIN_AGE_YEARS,
} from "@shared";

import { DiscoveryService } from "../discovery/discovery.service";
import { NotificationSender } from "../notification/notification.sender";

import {
  SAVED_SEARCH_CUTOFF_LAG_MS,
  SAVED_SEARCH_MIN_ALERT_GAP_MS,
  SAVED_SEARCH_SWEEP_BATCH_SIZE,
  SAVED_SEARCH_SWEEP_MAX_BATCHES,
  type SweptFrequency,
} from "./saved-search.constants";
import {
  SavedSearchRepository,
  type DueSavedSearch,
} from "./saved-search.repository";

export interface SweepResult {
  /** Due searches whose window this run claimed (cursor advanced). */
  readonly swept: number;
  /** Notifications sent: one per search with at least one new role. */
  readonly notified: number;
  /** True when the batch cap stopped the run with searches still due. */
  readonly capped: boolean;
}

const EMPTY_SWEEP: SweepResult = { swept: 0, notified: 0, capped: false };

// =============================================================================
// SavedSearchAlertService — the T-05 alert sweep, one frequency per run.
// -----------------------------------------------------------------------------
//   1. cutoff = now − lag; a search is due when its cursor is at least the
//      frequency's minimum gap older than the cutoff.
//   2. Early exit: if no open role went live after the OLDEST due cursor, no
//      search can have a match. Advance every due cursor in one statement.
//   3. Otherwise, per due search (batched, bounded): count the roles that went
//      live in (cursor, cutoff] using the DISCOVERY SERVICE's own query as
//      that talent — so the open-role predicate, moderation, suspended
//      producers, closed roles and every facet apply exactly as in the feed,
//      plus the talent's block list. Claim the window (cursor → cutoff,
//      newMatchCount += n) with a conditional update; only the run that
//      claims it notifies, once, for the whole window.
//
// Retry safety: the claim is a compare-and-set on the cursor the sweep read,
// done before the notification, and the minimum gap makes a re-run inside
// the same tick select nothing. A crash between claim and send loses that
// one alert (the badge count is still right); it never sends two.
//
// OFF searches are never selected. Ineligible owners (deleted, suspended, or
// a minor, who can apply to no role on ON-SET) are advanced without a count,
// so they never pile up as due.
// =============================================================================
@Injectable()
export class SavedSearchAlertService {
  private readonly logger = new Logger(SavedSearchAlertService.name);

  constructor(
    private readonly repo: SavedSearchRepository,
    private readonly discovery: DiscoveryService,
    private readonly sender: NotificationSender,
  ) {}

  async sweep(frequency: SweptFrequency, now: Date): Promise<SweepResult> {
    const cutoff = new Date(now.getTime() - SAVED_SEARCH_CUTOFF_LAG_MS);
    const dueBefore = new Date(
      cutoff.getTime() - SAVED_SEARCH_MIN_ALERT_GAP_MS[frequency],
    );

    const oldest = await this.repo.oldestDueCursor(frequency, dueBefore);
    if (!oldest) return EMPTY_SWEEP;

    const anyLive = await this.discovery.anyRoleWentLive({
      after: oldest,
      until: cutoff,
    });
    if (!anyLive) {
      const swept = await this.repo.advanceAllDue(frequency, dueBefore, cutoff);
      return { swept, notified: 0, capped: false };
    }

    let swept = 0;
    let notified = 0;
    for (let batch = 0; batch < SAVED_SEARCH_SWEEP_MAX_BATCHES; batch += 1) {
      const due = await this.repo.findDue(
        frequency,
        dueBefore,
        SAVED_SEARCH_SWEEP_BATCH_SIZE,
      );
      for (const search of due) {
        const outcome = await this.processIsolated(search, frequency, cutoff);
        if (outcome !== "lost") swept += 1;
        if (outcome === "notified") notified += 1;
      }
      if (due.length < SAVED_SEARCH_SWEEP_BATCH_SIZE) {
        return { swept, notified, capped: false };
      }
    }
    return { swept, notified, capped: true };
  }

  /**
   * processOne, but one bad search cannot stall the sweep. Rows come oldest
   * cursor first, so a search whose count keeps throwing would otherwise be
   * the first row of every run and every retry. It is logged and advanced
   * with no alert. If even the advance fails the database itself is the
   * problem: rethrow so the run fails and Cloud Scheduler retries it.
   */
  private async processIsolated(
    search: DueSavedSearch,
    frequency: SweptFrequency,
    cutoff: Date,
  ): Promise<"notified" | "quiet" | "lost"> {
    try {
      return await this.processOne(search, frequency, cutoff);
    } catch (err) {
      this.logger.error(
        `Saved search ${search.id} failed in the ${frequency} sweep; advanced without an alert`,
        err instanceof Error ? err.stack : String(err),
      );
      const claimed = await this.repo.claimWindow(
        search.id,
        frequency,
        search.lastAlertedAt,
        cutoff,
        0,
      );
      return claimed ? "quiet" : "lost";
    }
  }

  /**
   * One search: count, claim, notify. "lost" = another run or the talent
   * changed the row after it was read; that run owns the window.
   */
  private async processOne(
    search: DueSavedSearch,
    frequency: SweptFrequency,
    cutoff: Date,
  ): Promise<"notified" | "quiet" | "lost"> {
    const matches = await this.countMatches(search, cutoff);
    const claimed = await this.repo.claimWindow(
      search.id,
      frequency,
      search.lastAlertedAt,
      cutoff,
      matches,
    );
    if (!claimed) return "lost";
    if (matches === 0) return "quiet";
    await this.sender.send({
      type: NotificationTypes.SavedSearchMatch,
      recipientUserId: search.talent.userId,
      tokens: { count: String(matches), search: search.name },
      subjectType: NotificationSubjectTypes.SavedSearch,
      subjectId: search.id,
      actionRoute: savedSearchActionRoute(search.id),
    });
    return "notified";
  }

  private async countMatches(
    search: DueSavedSearch,
    cutoff: Date,
  ): Promise<number> {
    if (!isEligibleRecipient(search.talent, cutoff)) return 0;
    const filters = SavedSearchFilters.safeParse(search.filters);
    if (!filters.success) {
      // Validated on write, so this is drift (a retired facet value). The
      // search is still advanced: a query that cannot be read cannot match.
      this.logger.warn(
        `Saved search ${search.id} holds filters that no longer parse; skipped`,
      );
      return 0;
    }
    return this.discovery.countNewRolesForSearch(
      filters.data,
      { blockedProducerIds: search.talent.blockedProducers },
      { after: cursorOf(search), until: cutoff },
    );
  }
}

/** max(lastAlertedAt, createdAt): where this search's unseen window starts. */
export function cursorOf(
  search: Pick<DueSavedSearch, "lastAlertedAt" | "createdAt">,
): Date {
  const { lastAlertedAt, createdAt } = search;
  return lastAlertedAt && lastAlertedAt > createdAt ? lastAlertedAt : createdAt;
}

/**
 * Who may be told about new roles: a live, unsuspended adult account. The
 * minors rule is the apply rule (application.service): ON-SET has no roles a
 * minor may apply to, so an alert would only point at doors that are shut.
 */
export function isEligibleRecipient(
  talent: DueSavedSearch["talent"],
  now: Date,
): boolean {
  if (talent.deletedAt || talent.user.deletedAt || talent.user.suspendedAt) {
    return false;
  }
  if (talent.isMinor) return false;
  const age = ageFromDob(talent.dob, now);
  return age === null || age >= TALENT_MIN_AGE_YEARS;
}
