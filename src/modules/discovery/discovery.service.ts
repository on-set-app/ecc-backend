import { Injectable } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import type { ApplicationStatus, TalentProfile } from "@prisma/client";

import {
  ageFromDob,
  genderOf,
  normalizeTalentCategories,
  scoreRoleForTalent,
  SkillPick,
  DISCOVER_MATCH_CANDIDATE_LIMIT,
  Events,
  TALENT_MIN_AGE_YEARS,
  type DiscoverRoleView,
  type DiscoverRolesQuery,
  type DiscoverRolesResult,
  type SavedRoleDeadlinePayload,
  type TalentMatchInput,
} from "@shared";

import { NotFoundError, ValidationError } from "../../common/errors/app-error";
import { AppConfigService } from "../../config/config.service";
import { decodeCursor, encodeCursor } from "../../common/pagination/cursor";
import {
  publishedGovernorate,
  publishedLocation,
} from "../project/published-location";
import { GuardianMinors } from "../guardian/guardian-minors";
import { roleAudience, type RoleAudience } from "../guardian/minor-reach";
import { toDiscoverRoleProducer } from "../producer/producer.mapper";
import { roleCriteriaView } from "../project/role-criteria";
import { TalentRepository } from "../talent/talent.repository";

import {
  DiscoveryRepository,
  type DiscoverFacets,
  type DiscoverFilter,
  type DiscoverableRoleRow,
  type LiveWindow,
} from "./discovery.repository";
import { emitSettled } from "../../common/events/emit-settled";

// =============================================================================
// DiscoveryService — talent-side role browse.
// -----------------------------------------------------------------------------
// Pure read service: takes a query + the actor's userId, returns a paginated
// `DiscoverRolesResult`. The actor's existing applications and saved roles
// are joined into each row so the UI can branch on "you applied" / "saved"
// without extra round-trips.
//
// ON-SET Phase 7 adds role-fit ranking. Two sorts, two pagination
// strategies, and one rule that outranks both: see §"Ranking inputs" below.
// =============================================================================

// ---------------------------------------------------------------------------
// Ranking inputs
// ---------------------------------------------------------------------------
// What a role PAYS is not an input to what a talent SEES first, and no
// future requirement makes it one. A marketplace that orders its feed by
// payment sells position to whoever spends most, which is the dynamic this
// whole redesign exists to remove.
//
// The guarantee is structural rather than a comment: `RoleMatchInput` in
// shared/matching/role-match.ts has no payStatus and no payAmountEgp field,
// so `toMatchInput` below physically cannot pass them to the scorer. A
// spec asserts two roles identical except for pay score identically.
//
// A talent FILTERING for paid work is the opposite thing — their preference,
// applied after ranking — and lives in DiscoverRolesQuery.payStatus.
// ---------------------------------------------------------------------------

/** How far ahead the saved-call reminder looks. Rolling, not calendar. */
const SAVED_ROLE_REMINDER_WINDOW_MS = 24 * 60 * 60 * 1000;

/** What the service needs about the caller before it can score anything. */
interface Actor {
  readonly talentId: string | null;
  readonly match: TalentMatchInput | null;
  /** Producer profiles this talent blocked: their roles stay out of the feed. */
  readonly blockedProducerIds: readonly string[];
  /** UX phase B7: which roles this reader sees (minor-reach.ts). */
  readonly audience: RoleAudience;
}

@Injectable()
export class DiscoveryService {
  constructor(
    private readonly repo: DiscoveryRepository,
    private readonly talents: TalentRepository,
    private readonly events: EventEmitter2,
    private readonly config: AppConfigService,
    // UX phase B7: which roles a minor's account sees.
    private readonly guardianMinors: GuardianMinors,
  ) {}

  async listOpenRoles(
    userId: string,
    query: DiscoverRolesQuery,
  ): Promise<DiscoverRolesResult> {
    const actor = await this.resolveActor(userId);
    // A talent who blocked a producer doesn't see that producer's roles in
    // the feed (saved-search alerts already skip them; one rule for both).
    const filter: DiscoverFilter = {
      ...facetsOf(query),
      // Not a facet (a saved search never stores it), so it is added here
      // rather than in facetsOf.
      ...(query.projectId ? { projectId: query.projectId } : {}),
      limit: query.limit,
      ...(actor.blockedProducerIds.length
        ? { excludeProducerIds: actor.blockedProducerIds }
        : {}),
      audience: actor.audience,
      // Talent search phase: fitsMe needs a talent profile to compare with;
      // without one it is ignored.
      ...(query.fitsMe && actor.match ? { fitsTalent: actor.match } : {}),
    };

    // A caller with no talent profile has nothing to match against. Falling
    // back to newest-first beats returning an empty feed or a 400 — a
    // producer peeking at the talent surface should see roles, not an error.
    const sort = query.sort === "MATCH" && actor.match ? "MATCH" : "NEWEST";
    return sort === "MATCH"
      ? this.listByMatch(filter, actor, query.cursor)
      : this.listByNewest(filter, actor, query.cursor);
  }

  /**
   * Chronological feed — unchanged from Sprint 5. Keyset cursor on
   * (createdAt desc, id desc), which the composite index serves directly.
   */
  private async listByNewest(
    filter: DiscoverFilter,
    actor: Actor,
    cursor: string | undefined,
  ): Promise<DiscoverRolesResult> {
    const decoded = decodeCursor(cursor);
    if (
      decoded &&
      decoded.sortValue !== undefined &&
      decoded.sortValue !== null
    ) {
      // The cursor was minted under sort=MATCH. Reinterpreting it as a
      // keyset id would silently skip or repeat rows at the exact moment
      // the user flipped the sort pill — the least forgivable pagination
      // bug, because it looks like data loss.
      throw new ValidationError("Cursor does not match the requested sort");
    }
    const rows = await this.repo.listOpen({ ...filter, cursorId: decoded?.id });
    const hasMore = rows.length > filter.limit;
    const visible = hasMore ? rows.slice(0, filter.limit) : rows;
    const items = await this.toViews(visible, actor);
    return {
      items,
      nextCursor:
        hasMore && items.length > 0
          ? encodeCursor({ id: items[items.length - 1].id })
          : null,
      truncated: false,
      total: null,
    };
  }

  /**
   * Best-match feed. Scores a bounded window of the newest open roles and
   * ranks within it, paginating by offset inside that window.
   *
   * The window is the honest cost of computing the score on read: `matchPct`
   * is not a column, so there is no keyset to page on. When the window fills,
   * `truncated: true` tells the client that older open roles exist which
   * best-match never scored — the client says so instead of rendering an
   * ending that isn't one.
   */
  private async listByMatch(
    filter: DiscoverFilter,
    actor: Actor,
    cursor: string | undefined,
  ): Promise<DiscoverRolesResult> {
    const offset = decodeMatchOffset(cursor);
    const candidates = await this.repo.listOpenCandidates(
      filter,
      DISCOVER_MATCH_CANDIDATE_LIMIT,
    );
    const truncated = candidates.length > DISCOVER_MATCH_CANDIDATE_LIMIT;
    const window = truncated
      ? candidates.slice(0, DISCOVER_MATCH_CANDIDATE_LIMIT)
      : candidates;

    const scored = window
      .map((row) => ({ row, score: this.scoreFor(row, actor) }))
      .sort(compareScored);

    const page = scored.slice(offset, offset + filter.limit);
    const items = await this.toViews(
      page.map((s) => s.row),
      actor,
      new Map(page.map((s) => [s.row.id, s.score])),
    );
    const nextOffset = offset + page.length;
    const hasMore = nextOffset < scored.length;

    return {
      items,
      nextCursor:
        hasMore && items.length > 0
          ? encodeCursor({
              id: items[items.length - 1].id,
              sortValue: nextOffset,
            })
          : null,
      truncated,
      total: null,
    };
  }

  /**
   * The talent's saved casting calls, newest save first. Closed roles are
   * included and carry `closedAt` — see the repository for why.
   */
  async listSavedRoles(
    userId: string,
    limit: number,
    cursor: string | undefined,
  ): Promise<DiscoverRolesResult> {
    const actor = await this.resolveActor(userId);
    if (!actor.talentId) throw new NotFoundError("Talent profile not found");
    const decoded = decodeCursor(cursor);
    const [rows, total] = await Promise.all([
      this.repo.listSaved(actor.talentId, limit, decoded?.id),
      this.repo.countSaved(actor.talentId),
    ]);
    const hasMore = rows.length > limit;
    const visible = (hasMore ? rows.slice(0, limit) : rows).map((r) => r.role);
    // Every row here is saved by definition — skip the batch lookup and
    // assert it, rather than paying for a query whose answer we know.
    const items = await this.toViews(visible, actor, undefined, true);
    return {
      items,
      nextCursor:
        hasMore && items.length > 0
          ? encodeCursor({ id: items[items.length - 1].id })
          : null,
      truncated: false,
      total,
    };
  }

  /**
   * Save a role to drafts. Requires the role to be currently open — the
   * same 404 surface as reading it, so a talent can never save something
   * they were never shown. Idempotent.
   */
  async saveRole(userId: string, roleId: string): Promise<void> {
    const actor = await this.resolveActor(userId);
    if (!actor.talentId) throw new NotFoundError("Talent profile not found");
    const role = await this.repo.findOpenById(roleId, actor.audience);
    if (!role) throw new NotFoundError("Role not found");
    await this.repo.saveRole(actor.talentId, roleId);
  }

  /**
   * Remove a role from drafts. Deliberately does NOT require the role to be
   * open: a role that closes while saved must still be removable, or it is
   * trapped in the talent's drafts forever.
   */
  async unsaveRole(userId: string, roleId: string): Promise<void> {
    const actor = await this.resolveActor(userId);
    if (!actor.talentId) throw new NotFoundError("Talent profile not found");
    await this.repo.unsaveRole(actor.talentId, roleId);
  }

  /**
   * Read a single open role + the actor's application status (if any).
   * 404 hides "closed" / "non-PUBLISHED" / "missing" so we don't leak
   * project state to the talent.
   */
  async getOpenRole(userId: string, id: string): Promise<DiscoverRoleView> {
    const actor = await this.resolveActor(userId);
    const row = await this.repo.findOpenById(id, actor.audience);
    if (!row) throw new NotFoundError("Role not found");
    const [view] = await this.toViews([row], actor);
    return view;
  }

  /**
   * Remind talents about saved calls entering their final 24 hours.
   * Driven by SavedRoleDeadlineCron; returns the count for its log line.
   *
   * The window is rolling ("closes within 24 hours"), not a calendar day.
   * An hourly sweep cannot honestly promise "today" — a save examined at
   * 23:00 for a deadline at 22:00 tomorrow is not closing today, and the
   * copy says so.
   */
  async sweepSavedRoleDeadlines(now: Date, limit: number): Promise<number> {
    const until = new Date(now.getTime() + SAVED_ROLE_REMINDER_WINDOW_MS);
    const due = await this.repo.findSavedRolesDueForReminder(now, until, limit);
    if (due.length === 0) return 0;
    // Stamp first, emit second — see markDeadlineNotified for why a
    // duplicate push is the worse failure to risk.
    await this.repo.markDeadlineNotified(
      due.map((row) => row.id),
      now,
    );
    for (const row of due) {
      const payload: SavedRoleDeadlinePayload = {
        savedRoleId: row.id,
        roleId: row.roleId,
        recipientUserId: row.talent.userId,
        roleTitle: row.role.title,
        projectTitle: row.role.project.title,
      };
      await emitSettled(this.events, Events.SavedRoleDeadline, payload);
    }
    return due.length;
  }

  // ===========================================================================
  // Saved-search alerts (ON-SET 2, T-05)
  // ===========================================================================

  /**
   * How many roles went live inside `window` that the feed would show this
   * talent for `facets` right now. The feed's own query (open-role predicate,
   * moderation, suspended producers, closed roles, every facet) with the
   * window added, plus the talent's block list, which an alert honours the
   * same way the role-match alert does. Nothing about matching is restated.
   */
  countNewRolesForSearch(
    facets: DiscoverFacetsQuery,
    viewer: { readonly blockedProducerIds: readonly string[] },
    window: LiveWindow,
  ): Promise<number> {
    return this.repo.countWentLive(
      {
        ...facetsOf(facets),
        excludeProducerIds: viewer.blockedProducerIds,
        // UX phase B7: alerts go to adults only (isEligibleRecipient).
        audience: roleAudience(this.guardianMinors.isOn(), false),
      },
      window,
    );
  }

  /** One cheap query: did any open role go live inside `window` at all? */
  anyRoleWentLive(window: LiveWindow): Promise<boolean> {
    return this.repo.anyWentLive(window);
  }

  // ===========================================================================
  // Internals
  // ===========================================================================

  /**
   * Resolve the caller's talent profile once per request. Producers and
   * users without a profile yield a null actor on both axes — they can't
   * have applied, can't have saved, and can't be scored, so every derived
   * field is meaningfully empty rather than an error.
   */
  private async resolveActor(userId: string): Promise<Actor> {
    const talent = await this.talents.findByUserId(userId);
    if (!talent) {
      return {
        talentId: null,
        match: null,
        blockedProducerIds: [],
        audience: roleAudience(this.guardianMinors.isOn(), false),
      };
    }
    return {
      talentId: talent.id,
      match: toMatchInput(talent, {
        readinessCap: this.config.readiness.matchCap,
      }),
      blockedProducerIds: talent.blockedProducers ?? [],
      audience: roleAudience(this.guardianMinors.isOn(), talent.isMinor),
    };
  }

  private scoreFor(row: DiscoverableRoleRow, actor: Actor): number | null {
    if (!actor.match) return null;
    return scoreRoleForTalent(
      {
        categories: normalizeTalentCategories(
          row.categories?.length ? row.categories : [row.category],
        ),
        requiredSkills: row.requiredSkills,
        gender: row.gender ?? null,
        ageMin: row.ageMin ?? null,
        ageMax: row.ageMax ?? null,
        dialects: row.dialects,
        // Discovery reads PUBLISHED projects only — past submit, so set.
        governorate: publishedGovernorate(row.project.governorate),
        heightMinCm: row.heightMinCm ?? null,
        heightMaxCm: row.heightMaxCm ?? null,
        weightMinKg: row.weightMinKg ?? null,
        weightMaxKg: row.weightMaxKg ?? null,
        // UX phase B3a: look and level criteria.
        eyeColor: row.eyeColor,
        hairColor: row.hairColor,
        build: row.build,
        clothingSize: row.clothingSize,
        skillLevels: {
          languageLevel: row.languageLevel,
          experienceLevel: row.experienceLevel,
          professionalLevel: row.professionalLevel,
          licenceLevel: row.licenceLevel,
          stuntLevel: row.stuntLevel,
          accentLevel: row.accentLevel,
        },
      },
      actor.match,
    );
  }

  /**
   * Hydrate rows into wire views. Two batch lookups at most, whatever the
   * page size.
   *
   * `scores` lets the match path reuse the scores it already computed for
   * sorting instead of scoring every row twice. `allSaved` short-circuits
   * the saved lookup on the drafts read, where the answer is known.
   */
  private async toViews(
    rows: readonly DiscoverableRoleRow[],
    actor: Actor,
    scores?: Map<string, number | null>,
    allSaved = false,
  ): Promise<DiscoverRoleView[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const [statuses, saved] = await Promise.all([
      this.fetchApplicationStatusByRoleId(actor, ids),
      allSaved || !actor.talentId
        ? Promise.resolve(new Set<string>())
        : this.repo.findSavedRoleIds(actor.talentId, ids),
    ]);
    return rows.map((row) =>
      toDiscoverRoleView(row, {
        myStatus: statuses.get(row.id) ?? null,
        matchPct: scores
          ? (scores.get(row.id) ?? null)
          : this.scoreFor(row, actor),
        savedByMe: allSaved || saved.has(row.id),
      }),
    );
  }

  private async fetchApplicationStatusByRoleId(
    actor: Actor,
    roleIds: readonly string[],
  ): Promise<Map<string, ApplicationStatus>> {
    const out = new Map<string, ApplicationStatus>();
    if (roleIds.length === 0 || !actor.talentId) return out;
    const rows = await this.repo.findApplicationStatusesForTalent(
      actor.talentId,
      roleIds,
    );
    for (const row of rows) out.set(row.roleId, row.status);
    return out;
  }
}

/**
 * Sort by score descending, then newest, then id — the same tiebreakers the
 * chronological feed uses, so two roles that score identically appear in a
 * stable, explicable order rather than whatever the sort happened to do.
 */
function compareScored(
  a: { row: DiscoverableRoleRow; score: number | null },
  b: { row: DiscoverableRoleRow; score: number | null },
): number {
  const scoreDelta = (b.score ?? 0) - (a.score ?? 0);
  if (scoreDelta !== 0) return scoreDelta;
  const timeDelta = b.row.createdAt.getTime() - a.row.createdAt.getTime();
  if (timeDelta !== 0) return timeDelta;
  return b.row.id.localeCompare(a.row.id);
}

/**
 * The feed query's facets: what a saved search stores. Talent search phase:
 * the feed may send several categories or governorates; a saved search
 * stores one.
 */
export type DiscoverFacetsQuery = Pick<
  DiscoverRolesQuery,
  | "gender"
  | "q"
  | "payStatus"
  | "projectType"
  | "projectTypeKey"
  | "projectTypeGroup"
> & {
  readonly category?: DiscoverFacets["category"];
  readonly governorate?: DiscoverFacets["governorate"];
};

/**
 * Query → repository facets. One mapping for the feed and the saved-search
 * alert, so a facet can never apply to one and not the other.
 */
function facetsOf(query: DiscoverFacetsQuery): DiscoverFacets {
  return {
    category: query.category,
    gender: query.gender,
    governorate: query.governorate,
    q: query.q,
    payStatus: query.payStatus,
    projectType: query.projectType,
    projectTypeKey: query.projectTypeKey,
    projectTypeGroup: query.projectTypeGroup,
  };
}

/** Offset carried in the match cursor's `sortValue`, validated as a number. */
function decodeMatchOffset(cursor: string | undefined): number {
  const decoded = decodeCursor(cursor);
  if (!decoded) return 0;
  const { sortValue } = decoded;
  if (
    typeof sortValue !== "number" ||
    !Number.isInteger(sortValue) ||
    sortValue < 0
  ) {
    // A keyset cursor minted under sort=NEWEST. See listByNewest for why
    // silently reinterpreting it is worse than a 400.
    throw new ValidationError("Cursor does not match the requested sort");
  }
  return sortValue;
}

/**
 * `readinessCap` (READINESS_MATCH_CAP, talent profile phase B4): pass the
 * stored ready tabs so the scorer caps a talent ready for none of the role's
 * tabs. Off, readyTabs stays undefined: unknown, never capped.
 */
export function toMatchInput(
  talent: TalentProfile,
  {
    readinessCap = false,
    now = new Date(),
  }: { readinessCap?: boolean; now?: Date } = {},
): TalentMatchInput {
  const age = ageFromDob(talent.dob, now);
  // B3: an adult's playing age replaces the real age in the age facet. A
  // minor's is never honoured, so a minor is scored on dob as before. Minor
  // by the flag or by the dob (either is enough), the apply guard's rule.
  const minor = talent.isMinor || (age !== null && age < TALENT_MIN_AGE_YEARS);
  return {
    categories: normalizeTalentCategories(talent.categories),
    skills: talent.skills,
    gender: talent.gender,
    dialects: talent.dialects,
    governorate: talent.governorate,
    age,
    playingAgeMin: minor ? null : (talent.playingAgeMin ?? null),
    playingAgeMax: minor ? null : (talent.playingAgeMax ?? null),
    // Decision 14. The talent's own values, scoring their own feed — weight
    // is private to other audiences but this score is only ever shown to
    // the talent it describes.
    heightCm: talent.heightCm ?? null,
    weightKg: talent.weightKg ?? null,
    // Talent profile phase (B4): the stored ready tabs, for the not-ready
    // cap (a talent's own tabs; kept in step by every input write).
    ...(readinessCap && { readyTabs: talent.readyTabs ?? [] }),
    // UX phase B3a: the look values and the levels of the skill picks (bad
    // historical jsonb degrades to none, as on the profile read).
    eyeColor: talent.eyeColor,
    hairColor: talent.hairColor,
    build: talent.build,
    clothingSize: talent.clothingSize,
    skillLevels: pickLevels(talent.skillsDetailed),
  };
}

/** UX phase B3a: the stored levels of a talent's skill picks. */
function pickLevels(skillsDetailed: TalentProfile["skillsDetailed"]): string[] {
  const picks = SkillPick.array().safeParse(skillsDetailed);
  if (!picks.success) return [];
  return picks.data.flatMap((pick) => (pick.level ? [pick.level] : []));
}

interface ViewExtras {
  readonly myStatus: ApplicationStatus | null;
  readonly matchPct: number | null;
  readonly savedByMe: boolean;
}

function toDiscoverRoleView(
  row: DiscoverableRoleRow,
  extras: ViewExtras,
): DiscoverRoleView {
  // Read-boundary normalization: the PG enum still carries the legacy
  // values on paper, so map to canonical defensively (no-op post-backfill).
  const categories = normalizeTalentCategories(
    row.categories?.length ? row.categories : [row.category],
  );
  return {
    id: row.id,
    title: row.title,
    category: categories[0],
    categories,
    // UX phase B3a: the list shipped builds know (see toRoleView).
    gender: row.gender ? genderOf(row.gender) : null,
    ageMin: row.ageMin ?? null,
    ageMax: row.ageMax ?? null,
    heightMinCm: row.heightMinCm ?? null,
    heightMaxCm: row.heightMaxCm ?? null,
    weightMinKg: row.weightMinKg ?? null,
    weightMaxKg: row.weightMaxKg ?? null,
    // UX phase B3a.
    ...roleCriteriaView(row),
    payStatus: row.payStatus,
    payAmountEgp: row.payAmountEgp ?? null,
    headcount: row.headcount,
    description: row.description,
    createdAt: row.createdAt.toISOString(),
    closedAt: row.closedAt?.toISOString() ?? null,
    // Deprecated (round 4 set 2): the Calendar is gone, nothing is checked.
    conflict: null,
    project: {
      id: row.project.id,
      title: row.project.title,
      type: row.project.type,
      typeKey: row.project.typeKey,
      // PUBLISHED only (open-role predicate), so both are set; see
      // published-location.ts for the explicit fallback.
      ...publishedLocation(row.project),
      coverUrl: row.project.coverUrl ?? null,
      shootStart: row.project.shootStart?.toISOString() ?? null,
      shootEnd: row.project.shootEnd?.toISOString() ?? null,
      shootMode: row.project.shootMode,
      shootDays: row.project.shootDays,
      applyDeadline: row.project.applyDeadline?.toISOString() ?? null,
      producer: toDiscoverRoleProducer(row.project.producer),
    },
    myApplicationStatus: extras.myStatus,
    matchPct: extras.matchPct,
    savedByMe: extras.savedByMe,
  };
}
