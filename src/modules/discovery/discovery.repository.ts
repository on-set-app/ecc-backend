import { Injectable } from "@nestjs/common";
import type {
  ApplicationStatus,
  Gender,
  PayStatus,
  Prisma,
  ProducerProfile,
  Project,
  ProjectType,
  Role,
  TalentCategory,
} from "@prisma/client";

import {
  applyDeadlineCutoff,
  matchingCategories,
  roleGendersFound,
  type StoredGender,
  type TalentCategory as CanonicalTalentCategory,
} from "@shared";

import { PrismaService } from "../../infra/prisma/prisma.service";
import {
  minorReachableWhere,
  roleAudienceWhere,
  type RoleAudience,
} from "../guardian/minor-reach";
import {
  openRoleProjectWhere,
  openRoleWhere,
} from "../project/open-role.predicate";
import { listedVisibilities } from "../talent/helpers/visibility";
import type { PolicyProfile } from "../verification/producer-verification.policy";

/**
 * Facets a talent can narrow the feed by. Note that `payStatus` appears
 * here and nowhere in the ranking — a talent choosing to see only paid work
 * is stating their own preference; the platform ordering by pay would be
 * selling position. See shared/matching/role-match.ts.
 */
export interface DiscoverFilter {
  // Talent search phase: the feed may send several (any of them); a saved
  // search stores one.
  readonly category?:
    | CanonicalTalentCategory
    | readonly CanonicalTalentCategory[];
  readonly gender?: Gender;
  readonly governorate?: string | readonly string[];
  readonly q?: string;
  readonly payStatus?: PayStatus;
  /** Legacy: projects whose type key's legacyType is this (= Project.type). */
  readonly projectType?: ProjectType;
  /** Round 4 set 3: one type key; an unknown key matches nothing. */
  readonly projectTypeKey?: string;
  /** Round 4 set 3: any type of the group with this slug. */
  readonly projectTypeGroup?: string;
  /**
   * Round 4 set 3: one project's roles (the talent Project page). Feed only;
   * never part of a saved search.
   */
  readonly projectId?: string;
  /**
   * ON-SET 2 (T-05): producers whose roles this read leaves out. Only the
   * saved-search alert passes it (the talent's own block list, the same rule
   * the role-match alert applies); the feed does not, so its behaviour is
   * unchanged.
   */
  readonly excludeProducerIds?: readonly string[];
  /**
   * UX phase B7: which roles the reader may see (minor-reach.ts); absent is
   * ALL, as before. Not a facet: set from who is reading.
   */
  readonly audience?: RoleAudience;
  /**
   * Talent search phase (fitsMe): keep only the roles that do not clash with
   * this talent (roleFitsWhere). Feed only; never part of a saved search.
   */
  readonly fitsTalent?: RoleFitTalent;
  readonly cursorId?: string;
  readonly limit: number;
}

/** The talent details fitsMe compares a role with (from toMatchInput). */
export interface RoleFitTalent {
  readonly gender: StoredGender;
  /** Real age; not read when a playing age is set. Null: no usable dob. */
  readonly age: number | null;
  /** Both or neither; null for a minor (toMatchInput). */
  readonly playingAgeMin?: number | null;
  readonly playingAgeMax?: number | null;
  readonly heightCm: number | null;
  readonly weightKg: number | null;
}

/** One value or several, as a list. */
function listOf<T>(value: T | readonly T[] | undefined): readonly T[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? (value as readonly T[]) : [value as T];
}

/** `min ≤ value ≤ max` on a role's range, a blank end open. */
function rangeTakes(
  minField: "ageMin" | "heightMinCm" | "weightMinKg",
  maxField: "ageMax" | "heightMaxCm" | "weightMaxKg",
  low: number,
  high: number,
): Prisma.RoleWhereInput[] {
  return [
    { OR: [{ [minField]: null }, { [minField]: { lte: high } }] },
    { OR: [{ [maxField]: null }, { [maxField]: { gte: low } }] },
  ];
}

/**
 * Talent search phase (fitsMe): a role is kept unless it clashes with the
 * talent. Gender by the role-gender rule (roleGenderTakes: a role with no
 * gender takes everyone); the playing age, or the real age when none is
 * given, overlapping the role's age range (roleAgeFits); height and weight
 * inside the role's ranges. A blank on either side is no clash. Skills and
 * dialects never hide a role.
 */
export function roleFitsWhere(talent: RoleFitTalent): Prisma.RoleWhereInput[] {
  const out: Prisma.RoleWhereInput[] = [
    {
      OR: [
        { gender: null },
        { gender: { in: roleGendersFound(talent.gender) as Gender[] } },
      ],
    },
  ];
  const playMin = talent.playingAgeMin ?? null;
  const playMax = talent.playingAgeMax ?? null;
  if (playMin !== null && playMax !== null) {
    out.push(...rangeTakes("ageMin", "ageMax", playMin, playMax));
  } else if (talent.age !== null) {
    out.push(...rangeTakes("ageMin", "ageMax", talent.age, talent.age));
  }
  if (talent.heightCm !== null) {
    out.push(
      ...rangeTakes(
        "heightMinCm",
        "heightMaxCm",
        talent.heightCm,
        talent.heightCm,
      ),
    );
  }
  if (talent.weightKg !== null) {
    out.push(
      ...rangeTakes(
        "weightMinKg",
        "weightMaxKg",
        talent.weightKg,
        talent.weightKg,
      ),
    );
  }
  return out;
}

/** The facets alone: what is being looked for, not how a page is read. */
export type DiscoverFacets = Omit<DiscoverFilter, "cursorId" | "limit">;

/** A half-open time window `(after, until]`. */
export interface LiveWindow {
  readonly after: Date;
  readonly until: Date;
}

// Project + producer joined in one query so the discovery card can show
// producer name + verified flag without a per-row N+1.
export type DiscoverableRoleRow = Role & {
  project: Project & { producer: ProducerProfile };
};

/**
 * Round 4 set 3 (contract §3.5): at most one of the three is set (the query
 * schema refuses more). Project.type always holds the key's legacyType, so
 * the legacy facet keeps reading it. Archived types and groups still match.
 */
function projectTypeWhere(filter: DiscoverFacets): Prisma.ProjectWhereInput {
  if (filter.projectTypeKey) return { typeKey: filter.projectTypeKey };
  if (filter.projectTypeGroup) {
    return { typeEntry: { group: { slug: filter.projectTypeGroup } } };
  }
  if (filter.projectType) return { type: filter.projectType };
  return {};
}

@Injectable()
export class DiscoveryRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Fetch open roles for the talent feed.
   *
   * "Open" means:
   *   - Role's parent project status = PUBLISHED
   *   - Role's parent project deletedAt = null (defensive)
   *   - Role's closedAt = null
   *
   * Performance:
   *   - Sorted by createdAt DESC + id DESC for stable cursor pagination
   *     (timestamps can collide; the secondary id key prevents skip/dup).
   *   - +1 row beyond the limit so the caller can derive nextCursor
   *     without a count query.
   *   - The `role.project` relation is included in one query (no N+1).
   *
   * Filters:
   *   - category   → Role.categories overlaps the values the shared rule
   *                  matches (round 4 set 3: MODEL ↔ the modeling family)
   *   - gender     → Role.gender (talent's matching gender); UX phase B3a:
   *                  compared on the list shipped builds know
   *                  (roleGendersFound), so OTHER also finds NON_BINARY
   *   - governorate → exact match on Project.governorate (location facet
   *                   is on the project, not the role)
   *   Talent search phase: category and governorate may be several (any of
   *   them), and fitsTalent drops the roles that clash (roleFitsWhere).
   */
  /**
   * Read a single open role by id. Returns null if the role doesn't
   * exist, has been closed, or its parent project isn't PUBLISHED.
   * Used by the talent role detail screen.
   */
  findOpenById(
    id: string,
    audience: RoleAudience,
  ): Promise<DiscoverableRoleRow | null> {
    return this.prisma.role.findFirst({
      // QA 2026-11-02: same "open" as the feed — a suspended producer's or a
      // lapsed-deadline role must not open from a stale link either. UX
      // phase B7: and the same audience.
      where: {
        AND: [
          { id, ...openRoleWhere(new Date()) },
          roleAudienceWhere(audience),
        ],
      },
      include: { project: { include: { producer: true } } },
    });
  }

  /**
   * Find a single application by (roleId, talentId) — used to populate
   * `myApplicationStatus` on a DiscoverRoleView for the role detail page.
   * Returns null if the talent hasn't applied to this role.
   */
  findApplicationStatus(
    roleId: string,
    talentId: string,
  ): Promise<{ status: ApplicationStatus } | null> {
    return this.prisma.application.findUnique({
      where: { roleId_talentId: { roleId, talentId } },
      select: { status: true },
    });
  }

  /**
   * Bulk variant — for the list endpoint, fetch all applications the
   * talent has against any of the roles we're about to return. Avoids
   * N+1: one extra query covers all rows.
   */
  findApplicationStatusesForTalent(
    talentId: string,
    roleIds: readonly string[],
  ): Promise<Array<{ roleId: string; status: ApplicationStatus }>> {
    if (roleIds.length === 0) return Promise.resolve([]);
    return this.prisma.application.findMany({
      where: { talentId, roleId: { in: [...roleIds] } },
      select: { roleId: true, status: true },
    });
  }

  /**
   * The WHERE clause shared by both sort modes and by the candidate-window
   * fetch. Extracted so a filter can never apply to one sort and not the
   * other — a divergence there would look like roles randomly appearing and
   * disappearing when the user flips the sort pill.
   */
  private buildOpenWhere(filter: DiscoverFacets): Prisma.RoleWhereInput {
    const categories = listOf(filter.category);
    const governorates = listOf(filter.governorate);
    return {
      // UX phase B7: who the role is for (minor-reach.ts).
      AND: [
        roleAudienceWhere(filter.audience ?? "ALL"),
        ...(filter.fitsTalent ? roleFitsWhere(filter.fitsTalent) : []),
      ],
      closedAt: null,
      ...(filter.projectId ? { projectId: filter.projectId } : {}),
      project: {
        // Q1.5 (QA T-18) + QA 2026-11-02: ended shoots, lapsed deadlines and
        // suspended/deleted producers are out of the feed at once, not at
        // the next hourly sweep. See open-role.predicate.ts.
        ...openRoleProjectWhere(new Date()),
        // Talent search phase: one or several (any of them).
        ...(governorates.length === 1
          ? { governorate: governorates[0] }
          : governorates.length > 1
            ? { governorate: { in: [...governorates] } }
            : {}),
        ...projectTypeWhere(filter),
      },
      // ON-SET Phase 2: filter targets categories[] (GIN-indexed). The
      // backfill guarantees categories ⊇ {category} on every row, so this
      // strictly widens the old scalar match once multi-category roles ship.
      // Round 4 set 3 (§1.2): a MODEL filter finds roles for any modeling
      // kind, and a kind's filter also finds MODEL ("any kind") roles.
      ...(categories.length
        ? { categories: { hasSome: matchingCategories(categories) } }
        : {}),
      ...(filter.gender
        ? { gender: { in: roleGendersFound(filter.gender) } }
        : {}),
      ...(filter.payStatus ? { payStatus: filter.payStatus } : {}),
      // ON-SET Phase 7 free text. This is `ILIKE '%term%'`, which no B-tree
      // index can serve — it is a scan bounded by the predicates above
      // (open roles of published projects), which is a small enough slice
      // to be fine at current volume. The trigger for revisiting is open
      // roles passing roughly 10k, at which point this wants a pg_trgm GIN
      // index over (title, description). Written down so the next person
      // finds a decision rather than an oversight.
      ...(filter.q
        ? {
            OR: [
              { title: { contains: filter.q, mode: "insensitive" as const } },
              {
                description: {
                  contains: filter.q,
                  mode: "insensitive" as const,
                },
              },
              {
                project: {
                  title: { contains: filter.q, mode: "insensitive" as const },
                },
              },
            ],
          }
        : {}),
      ...(filter.excludeProducerIds?.length
        ? {
            NOT: {
              project: { producerId: { in: [...filter.excludeProducerIds] } },
            },
          }
        : {}),
    };
  }

  // ===========================================================================
  // Went-live windows (ON-SET 2, T-05 saved-search alerts)
  // ===========================================================================

  /**
   * Roles that became visible inside `window`. A role goes live when both it
   * exists and its project is public: GREATEST(role.createdAt,
   * project.firstPublishedAt), the same definition the admin funnel uses
   * ("opened"). firstPublishedAt is set once, by the first approval, and
   * never moves, so a re-approval after a live edit does not make old roles
   * new again.
   *
   * GREATEST(a, b) > after  ⇔  a > after OR b > after
   * GREATEST(a, b) <= until ⇔  a <= until AND b <= until
   */
  private wentLiveWhere(window: LiveWindow): Prisma.RoleWhereInput {
    return {
      AND: [
        {
          OR: [
            { createdAt: { gt: window.after } },
            { project: { firstPublishedAt: { gt: window.after } } },
          ],
        },
        { createdAt: { lte: window.until } },
        { project: { firstPublishedAt: { lte: window.until } } },
      ],
    };
  }

  /**
   * How many roles the feed would show for `filter` right now that went live
   * inside `window`. The feed's own WHERE (buildOpenWhere) plus the window:
   * nothing about matching is restated here.
   */
  countWentLive(filter: DiscoverFacets, window: LiveWindow): Promise<number> {
    return this.prisma.role.count({
      where: { AND: [this.buildOpenWhere(filter), this.wentLiveWhere(window)] },
    });
  }

  /** The sweep's cheap early exit: did ANY open role go live in `window`? */
  async anyWentLive(window: LiveWindow): Promise<boolean> {
    const row = await this.prisma.role.findFirst({
      where: { AND: [this.buildOpenWhere({}), this.wentLiveWhere(window)] },
      select: { id: true },
    });
    return row !== null;
  }

  listOpen(filter: DiscoverFilter): Promise<DiscoverableRoleRow[]> {
    return this.prisma.role.findMany({
      where: this.buildOpenWhere(filter),
      take: filter.limit + 1,
      ...(filter.cursorId ? { cursor: { id: filter.cursorId }, skip: 1 } : {}),
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: { project: { include: { producer: true } } },
    });
  }

  /**
   * The candidate window for best-match sorting (ON-SET Phase 7).
   *
   * `matchPct` is computed per request against the requesting talent — it is
   * not a column, so there is nothing to keyset-paginate on. Best-match
   * therefore scores a bounded slice of the newest open roles and ranks
   * within it. `take` is `limit + 1` so the caller can tell a full window
   * (older roles exist that were never scored) from an exhausted one, and
   * say so on the wire rather than implying the feed ended.
   */
  listOpenCandidates(
    filter: DiscoverFilter,
    candidateLimit: number,
  ): Promise<DiscoverableRoleRow[]> {
    return this.prisma.role.findMany({
      where: this.buildOpenWhere(filter),
      take: candidateLimit + 1,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: { project: { include: { producer: true } } },
    });
  }
  // ===========================================================================
  // Saved roles / drafts (ON-SET Phase 7)
  // ===========================================================================

  /**
   * Which of `roleIds` this talent has saved. One query per page, same
   * shape as the application-status batch above.
   */
  async findSavedRoleIds(
    talentId: string,
    roleIds: readonly string[],
  ): Promise<Set<string>> {
    if (roleIds.length === 0) return new Set();
    const rows = await this.prisma.savedRole.findMany({
      where: { talentId, roleId: { in: [...roleIds] } },
      select: { roleId: true },
    });
    return new Set(rows.map((r) => r.roleId));
  }

  /**
   * Idempotent save. A double-tapped bookmark must not 409 — the user's
   * intent ("this is saved") is already satisfied, and an error on the
   * second tap would be a lie about the state of their drafts.
   */
  async saveRole(talentId: string, roleId: string): Promise<void> {
    await this.prisma.savedRole.upsert({
      where: { talentId_roleId: { talentId, roleId } },
      create: { talentId, roleId },
      update: {},
    });
  }

  /** Idempotent unsave — deleteMany, so removing a non-existent save is a no-op. */
  async unsaveRole(talentId: string, roleId: string): Promise<void> {
    await this.prisma.savedRole.deleteMany({ where: { talentId, roleId } });
  }

  /**
   * The talent's drafts, newest save first.
   *
   * Deliberately NOT filtered by `closedAt` or project status. A role that
   * closes after being saved must stay visible and marked closed: an item
   * that vanishes without explanation reads as data loss, one struck
   * through reads as information. Soft-deleted projects are the exception —
   * those rows are gone, not closed.
   */
  listSaved(
    talentId: string,
    limit: number,
    cursorId?: string,
  ): Promise<Array<{ role: DiscoverableRoleRow }>> {
    return this.prisma.savedRole.findMany({
      where: { talentId, role: { project: { deletedAt: null } } },
      take: limit + 1,
      ...(cursorId
        ? {
            cursor: { talentId_roleId: { talentId, roleId: cursorId } },
            skip: 1,
          }
        : {}),
      orderBy: [{ createdAt: "desc" }, { roleId: "desc" }],
      select: {
        role: { include: { project: { include: { producer: true } } } },
      },
    });
  }

  /** Total saved roles for the Drafts badge. Same predicate as listSaved. */
  countSaved(talentId: string): Promise<number> {
    return this.prisma.savedRole.count({
      where: { talentId, role: { project: { deletedAt: null } } },
    });
  }

  /**
   * Saved roles whose apply deadline falls inside `(now, until]` and which
   * have not been reminded yet.
   *
   * The role must still be OPEN. Reminding someone about a call that
   * already closed is worse than silence — it sends them to a dead end and
   * teaches them to ignore the next one.
   *
   * Everything the notification renders is selected here so the listener
   * never re-queries what the sweep already had in hand.
   */
  findSavedRolesDueForReminder(
    now: Date,
    until: Date,
    limit: number,
  ): Promise<
    Array<{
      id: string;
      roleId: string;
      role: {
        title: string;
        project: { title: string };
      };
      talent: { userId: string };
    }>
  > {
    return this.prisma.savedRole.findMany({
      where: {
        deadlineNotifiedAt: null,
        role: {
          closedAt: null,
          project: {
            deletedAt: null,
            status: "PUBLISHED",
            // Round 4 (G): applications close when the deadline's Cairo
            // day ends, so "closes within the window" is a deadline day in
            // [today, day(until)) — see applyDeadlineCutoff.
            applyDeadline: {
              gte: applyDeadlineCutoff(now),
              lt: applyDeadlineCutoff(until),
            },
          },
        },
      },
      select: {
        id: true,
        roleId: true,
        role: { select: { title: true, project: { select: { title: true } } } },
        talent: { select: { userId: true } },
      },
      take: limit,
    });
  }

  /**
   * Stamp the reminders as sent.
   *
   * Called BEFORE the events are emitted, not after: a duplicate lock-screen
   * push is a worse failure than a missed one, and stamping first means a
   * crash mid-fan-out loses at most the remainder of one batch instead of
   * re-notifying everyone on the next tick.
   */
  async markDeadlineNotified(
    savedRoleIds: readonly string[],
    now: Date,
  ): Promise<void> {
    if (savedRoleIds.length === 0) return;
    await this.prisma.savedRole.updateMany({
      where: { id: { in: [...savedRoleIds] }, deadlineNotifiedAt: null },
      data: { deadlineNotifiedAt: now },
    });
  }

  /**
   * Open roles of one project with the fields the role-match fan-out
   * needs (category + gender for matching, title + producer name for
   * rendering).
   */
  listOpenRolesForProject(
    projectId: string,
    audience: RoleAudience,
  ): Promise<
    Array<{
      id: string;
      title: string;
      category: string;
      gender: Gender | null;
      project: { id: string; title: string; producer: { companyName: string } };
    }>
  > {
    return this.prisma.role.findMany({
      // UX phase B7: the roles an adult may see (the fan-out reaches no
      // guardian-managed profile).
      where: {
        AND: [
          { projectId, ...openRoleWhere(new Date()) },
          roleAudienceWhere(audience),
        ],
      },
      select: {
        id: true,
        title: true,
        category: true,
        gender: true,
        project: {
          select: {
            id: true,
            title: true,
            producer: { select: { companyName: true } },
          },
        },
      },
      orderBy: { createdAt: "asc" },
    });
  }

  /**
   * UX phase B3a: the producer's verification fields, for the visibility
   * rule of the role-match fan-out (talent/helpers/visibility.ts).
   */
  findProducerVerification(producerId: string): Promise<PolicyProfile | null> {
    return this.prisma.producerProfile.findUnique({
      where: { id: producerId },
      select: {
        entityType: true,
        verified: true,
        verifiedAt: true,
        verificationExpiresAt: true,
        verifiedEntityType: true,
      },
    });
  }

  /**
   * Talents eligible for a role-match alert: search-visible profiles whose
   * categories overlap the published roles', who have not blocked this
   * producer. Most-recently-active first so the fan-out cap keeps the
   * engaged users when a match set is huge. Gender is matched per role by
   * the listener. UX phase B3a: search-visible for this producer, so a
   * VERIFIED_PRODUCERS talent only when `producerVerified`.
   */
  findMatchingTalentUsers(
    categories: TalentCategory[],
    cap: number,
    producerId: string,
    producerVerified: boolean,
    guardianMinors: boolean,
  ): Promise<
    Array<{
      userId: string;
      talentId: string;
      gender: Gender;
      categories: TalentCategory[];
    }>
  > {
    return this.prisma.talentProfile
      .findMany({
        where: {
          deletedAt: null,
          hiddenAt: null,
          visibility: { in: listedVisibilities(producerVerified) },
          categories: { hasSome: categories },
          NOT: { blockedProducers: { has: producerId } },
          user: { deletedAt: null },
          // UX phase B7: the minors a non-producer may reach (no
          // guardian-managed profile, whatever the switch).
          ...minorReachableWhere({
            switchOn: guardianMinors,
            verifiedProducer: false,
          }),
        },
        select: { id: true, userId: true, gender: true, categories: true },
        orderBy: { lastActiveAt: "desc" },
        take: cap,
      })
      .then((rows) =>
        rows.map(({ id, ...rest }) => ({ ...rest, talentId: id })),
      );
  }

  /** (role, talent) pairs among these that were already alerted. */
  findRoleMatchAlerts(
    roleIds: readonly string[],
    talentIds: readonly string[],
  ): Promise<Array<{ roleId: string; talentId: string }>> {
    if (roleIds.length === 0 || talentIds.length === 0) {
      return Promise.resolve([]);
    }
    return this.prisma.roleMatchAlert.findMany({
      where: { roleId: { in: [...roleIds] }, talentId: { in: [...talentIds] } },
      select: { roleId: true, talentId: true },
    });
  }

  /** Idempotent — the (roleId, talentId) unique key absorbs a replay. */
  async recordRoleMatchAlerts(
    pairs: ReadonlyArray<{ roleId: string; talentId: string }>,
  ): Promise<void> {
    if (pairs.length === 0) return;
    await this.prisma.roleMatchAlert.createMany({
      data: [...pairs],
      skipDuplicates: true,
    });
  }
}
