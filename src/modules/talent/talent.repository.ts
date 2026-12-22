import { Injectable } from "@nestjs/common";
import {
  Prisma,
  type BodyBuild,
  type ClothingSize,
  type ExternalCredit,
  type EyeColor,
  type Gender,
  type HairColor,
  type TalentProfile,
} from "@prisma/client";

import {
  ApplicationStatuses,
  BookingStatuses,
  matchingCategories,
  talentGendersFound,
  type BookingStatus,
  type ProfileTab,
  type ReadinessSectionKey,
  type TalentCategory,
  type TalentPrompt,
} from "@shared";

import { PrismaService } from "../../infra/prisma/prisma.service";
import { talentHasNotBlocked } from "../booking/booking-closed";
import {
  recordActionConsents,
  type ConsentWrite,
} from "../consent/consent-write";
import { minorReachableWhere, type MinorViewer } from "../guardian/minor-reach";
import { adultCutoff } from "../project/minor-roles-cleanup";
import { lockUserForRoleWrite } from "../referral/referral-redemption.service";

import {
  countReadinessCredits,
  sectionStamps,
  syncReadyTabs,
} from "./helpers/readiness";
import { listedVisibilities } from "./helpers/visibility";
import type { BlockedProducerRow } from "./talent.mapper";

/** A booking the talent said yes to — the point contact details unlock. */
const CONTACT_REVEAL_BOOKING_STATUSES: readonly BookingStatus[] = [
  BookingStatuses.ACCEPTED,
  BookingStatuses.COMPLETED,
];

// Single-profile reads carry the full media gallery plus the self-added
// external credits (newest first — the emission order on the public view).
// Search rows must NOT use this include: they only ever project the
// primary headshot (see search()).
const PROFILE_INCLUDE = {
  mediaAssets: true,
  externalCredits: { orderBy: { createdAt: "desc" } },
} as const satisfies Prisma.TalentProfileInclude;

/**
 * What a talent search row maps (toTalentSearchRow): the primary headshot and
 * the showreel's length, never the full gallery — loading every image and
 * video row per result was the most expensive part of the search at scale.
 * At most two rows per talent: one primary image, and one live showreel (a
 * partial unique index). Saved-talent rows use the same include.
 */
export const TALENT_SEARCH_ROW_INCLUDE = {
  mediaAssets: {
    where: {
      deletedAt: null,
      OR: [
        { isPrimary: true, kind: "IMAGE" },
        { isShowreel: true, kind: "VIDEO" },
      ],
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  },
} as const satisfies Prisma.TalentProfileInclude;

// N-07 Blocked accounts: recognisable, never contactable.
const BLOCKED_PRODUCER_SELECT = {
  id: true,
  companyName: true,
  companyType: true,
  logoUrl: true,
  verified: true,
} as const satisfies Prisma.ProducerProfileSelect;

export interface TalentSearchAgeRange {
  readonly min?: number;
  readonly max?: number;
}

export interface TalentSearchFilter {
  readonly category?: TalentCategory;
  readonly gender?: Gender;
  readonly governorate?: string;
  // Inclusive age range in years, either end open. See ageRangeWhere.
  readonly ageRange?: TalentSearchAgeRange;
  readonly openToTravel?: boolean;
  // Case-insensitive substring of the display name or stage name.
  readonly nameQuery?: string;
  readonly cursorId?: string;
  readonly limit: number;
  // Producer issuing the search. Used to honor talent's blocked-producer
  // list — talent who has blocked this producer is excluded.
  readonly requestingProducerId: string;
  // Talent profile phase (B4): one group of the ready-first order — talent
  // ready (or not) for `tab` — resumed strictly after `after` in the usual
  // (lastActiveAt desc, id desc) order. Replaces cursorId when set.
  readonly readiness?: ReadinessGroup;
  // UX phase B3a: the producer is verified right now, so VERIFIED_PRODUCERS
  // talent is listed too (helpers/visibility.ts).
  readonly producerVerified: boolean;
  // UX phase B3a: exact look filters.
  readonly eyeColor?: EyeColor;
  readonly hairColor?: HairColor;
  readonly build?: BodyBuild;
  readonly clothingSize?: ClothingSize;
  // UX phase B3a: one entry per level filter: the stored levels that meet it
  // (skillLevelsAtLeast). A talent matches an entry with a pick at any of
  // them; every entry must match.
  readonly skillLevels?: readonly (readonly string[])[];
  // UX phase B7: the minor rule for this producer (minor-reach.ts).
  readonly minors: MinorViewer;
}

/**
 * UX phase B3a: the level filters as where clauses. Stored level values are
 * unique across scales, so a level alone names its scale; containment on
 * the skillsDetailed jsonb (`@>`) finds a pick holding it.
 */
function skillLevelsWhere(
  skillLevels: readonly (readonly string[])[] | undefined,
): Prisma.TalentProfileWhereInput[] {
  return (skillLevels ?? []).map((levels) => ({
    OR: levels.map((level) => ({
      skillsDetailed: { array_contains: [{ level }] },
    })),
  }));
}

/**
 * B4: limits of the ready-first search's snapshot transaction, the values
 * the block (talent-block.repository) and bulk-transition
 * (application.repository) transactions use. Prisma's defaults (2s to get a
 * connection, 5s to run) would turn a busy pool into a 500 where a plain
 * read waits for a connection.
 */
const SEARCH_SNAPSHOT_TIMEOUT_MS = 15_000;
const SEARCH_SNAPSHOT_MAX_WAIT_MS = 5_000;

/** B4: a readiness group of the ready-first talent search. */
export interface ReadinessGroup {
  readonly tab: ProfileTab;
  readonly ready: boolean;
  readonly after?: { readonly lastActiveAt: Date; readonly id: string };
}

/** Options of TalentRepository.update. */
export interface TalentUpdateOptions {
  /** B4: sections the write carries, stamped in sectionsSavedAt at `at`. */
  readonly stampSections?: readonly ReadinessSectionKey[];
  readonly at?: Date;
}

/**
 * The search's age range (B3), as at most one condition. Who matches, and on
 * what:
 *
 *   1. an adult with a playing age: the playing age overlaps the range
 *      (bounds inclusive, an open end dropped), whatever hideAge says;
 *   2. a minor: dob, as before, whatever hideAge says (casting children
 *      needs it; a minor's playing age is never honoured);
 *   3. an adult with no playing age and hideAge off: dob, as before;
 *   4. an adult with no playing age and hideAge on: never. Matching them on
 *      dob would let repeated searches (ageMin = ageMax = N) pin down the
 *      age they hide. A search without an age range still lists them.
 *
 * "Adult" holds by the flag AND the dob: a minor is `isMinor` or a dob after
 * adultCutoff, the shape minorTalentWhere uses, so either one saying minor
 * is enough. "No playing age" is either column null: the schema keeps them
 * both-or-neither, and a half-set row is treated as none, as in roleAgeFits.
 * The first branch below is group 1, the second groups 2 and 3; nobody is in
 * both.
 *
 * Age → dob bounds (year resolution is fine here; off-by-a-day on the
 * boundary is an accepted UX trade for not introducing a clock-skew
 * surface). dobMin = oldest allowed dob (= now - ageMax years), dobMax
 * = youngest allowed dob (= now - ageMin years). Naming follows date
 * semantics, not age semantics, to keep the query readable.
 */
export function ageRangeWhere(
  range: TalentSearchAgeRange | undefined,
  now: Date = new Date(),
): Prisma.TalentProfileWhereInput[] {
  const min = range?.min;
  const max = range?.max;
  if (min === undefined && max === undefined) return [];
  const dobMin =
    max !== undefined
      ? new Date(now.getFullYear() - max - 1, now.getMonth(), now.getDate())
      : undefined;
  const dobMax =
    min !== undefined
      ? new Date(now.getFullYear() - min, now.getMonth(), now.getDate())
      : undefined;
  const cutoff = adultCutoff(now);
  return [
    {
      OR: [
        {
          isMinor: false,
          dob: { lte: cutoff },
          playingAgeMin: {
            not: null,
            ...(max !== undefined ? { lte: max } : {}),
          },
          playingAgeMax: {
            not: null,
            ...(min !== undefined ? { gte: min } : {}),
          },
        },
        {
          OR: [
            { isMinor: true },
            { dob: { gt: cutoff } },
            {
              hideAge: false,
              OR: [{ playingAgeMin: null }, { playingAgeMax: null }],
            },
          ],
          dob: {
            ...(dobMin ? { gte: dobMin } : {}),
            ...(dobMax ? { lte: dobMax } : {}),
          },
        },
      ],
    },
  ];
}

/** The producer a saved-talent list is read for. */
export interface OpeningProducer {
  readonly id: string;
  readonly canSearchTalent: boolean;
  /** UX phase B3a: verified right now (helpers/visibility.ts). */
  readonly verified: boolean;
  // UX phase B7: the minor rule for this producer (minor-reach.ts).
  readonly minors: MinorViewer;
}

/**
 * B5: the profiles this producer could open right now, as one where clause —
 * TalentService.assertProducerMayView in SQL, step for step, so the saved
 * list never shows a row whose profile read would refuse. Keep the two in
 * step (test/integration/saved-talent.spec.ts checks them against each
 * other):
 *   1. not soft-deleted;
 *   2. no moderation hide, no minor this producer may not reach
 *      (minorReachableWhere, UX phase B7), no block of this producer;
 *   3. listed for this producer (PUBLIC; UX phase B3a: VERIFIED_PRODUCERS for
 *      a verified one), or an accepted (or completed) booking with this
 *      producer, or an application to one of its roles the talent has not
 *      withdrawn (hasAcceptedBookingWithProducer, hasLiveApplicationToProducer);
 *   4. the search lock: a producer who has not unlocked talent search sees
 *      only talent who applied to them (hasApplicationToProducer).
 */
export function openableByProducer(
  producer: OpeningProducer,
): Prisma.TalentProfileWhereInput {
  const appliedToProducer: Prisma.ApplicationWhereInput = {
    role: { project: { producerId: producer.id } },
  };
  return {
    deletedAt: null,
    hiddenAt: null,
    NOT: { blockedProducers: { has: producer.id } },
    AND: [
      minorReachableWhere(producer.minors),
      {
        OR: [
          { visibility: { in: listedVisibilities(producer.verified) } },
          {
            bookings: {
              some: {
                producerId: producer.id,
                status: { in: [...CONTACT_REVEAL_BOOKING_STATUSES] },
              },
            },
          },
          {
            applications: {
              some: {
                ...appliedToProducer,
                status: { not: ApplicationStatuses.WITHDRAWN },
              },
            },
          },
        ],
      },
      ...(producer.canSearchTalent
        ? []
        : [{ applications: { some: appliedToProducer } }]),
    ],
  };
}

@Injectable()
export class TalentRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** B5: has this producer saved this talent? One unique-index lookup. */
  async isSavedByProducer(
    talentId: string,
    producerId: string,
  ): Promise<boolean> {
    const row = await this.prisma.savedTalent.findUnique({
      where: { producerId_talentId: { producerId, talentId } },
      select: { id: true },
    });
    return row !== null;
  }

  /**
   * Q1.7: has this talent applied to any of the producer's projects? Lets a
   * producer who has not unlocked search still review their own applicants.
   */
  async hasApplicationToProducer(
    talentId: string,
    producerId: string,
  ): Promise<boolean> {
    const count = await this.prisma.application.count({
      where: { talentId, role: { project: { producerId } } },
    });
    return count > 0;
  }

  /**
   * An application of this talent to one of this producer's roles that the
   * talent has not withdrawn: the opt-in that shows an APPLICATIONS_ONLY
   * profile to that producer (visibility matrix, docs/mvp-plan.md).
   */
  async hasLiveApplicationToProducer(
    talentId: string,
    producerId: string,
  ): Promise<boolean> {
    const count = await this.prisma.application.count({
      where: {
        talentId,
        status: { not: ApplicationStatuses.WITHDRAWN },
        role: { project: { producerId } },
      },
    });
    return count > 0;
  }

  /**
   * QA 2026-11-02: contact details (social links) are revealed to a producer
   * only once a booking between the two was accepted. Never while the talent
   * has blocked the producer (round 4 simplification 02: a blocked pair's
   * bookings do not count as booked; the profile read 404s before this).
   */
  async hasAcceptedBookingWithProducer(
    talentId: string,
    producerId: string,
  ): Promise<boolean> {
    const count = await this.prisma.booking.count({
      where: {
        talentId,
        producerId,
        status: { in: [...CONTACT_REVEAL_BOOKING_STATUSES] },
        talent: talentHasNotBlocked(producerId),
      },
    });
    return count > 0;
  }

  findByUserId(userId: string): Promise<TalentProfile | null> {
    return this.prisma.talentProfile.findUnique({
      where: { userId },
      include: PROFILE_INCLUDE,
    });
  }

  findById(id: string): Promise<TalentProfile | null> {
    return this.prisma.talentProfile.findUnique({
      where: { id },
      include: PROFILE_INCLUDE,
    });
  }

  /** Share-slug lookup for GET /v1/public/talents/by-slug/:slug. */
  findBySlug(slug: string): Promise<TalentProfile | null> {
    return this.prisma.talentProfile.findUnique({
      where: { slug },
      include: PROFILE_INCLUDE,
    });
  }

  /**
   * Create the profile and stamp its share slug in one transaction. The
   * slug suffix is the last 6 chars of the generated cuid, so the row must
   * exist before the final slug can be composed — same
   * `{base}-{right(id,6)}` shape as the migration backfill. The ready tabs
   * (B4) are computed in the same transaction.
   */
  create(
    data: Prisma.TalentProfileCreateInput,
    slugBase: string,
  ): Promise<TalentProfile> {
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.talentProfile.create({ data });
      await syncReadyTabs(tx, created.id);
      return tx.talentProfile.update({
        where: { id: created.id },
        data: { slug: `${slugBase}-${created.id.slice(-6)}` },
        include: PROFILE_INCLUDE,
      });
    });
  }

  /**
   * UX phase B7: guardian setup's write, under the account's row lock so two
   * parallel setups cannot both create. Returns the profile the account
   * already has, untouched (`created: false`), or the child profile made
   * here with its guardian consent tick (context: the profile). No share
   * slug: a child profile is never read by one.
   */
  createGuardianManaged(
    userId: string,
    data: Omit<Prisma.TalentProfileCreateInput, "user">,
    consents: ConsentWrite,
  ): Promise<{ profile: TalentProfile; created: boolean }> {
    return this.prisma.$transaction(async (tx) => {
      await lockUserForRoleWrite(tx, userId);
      const existing = await tx.talentProfile.findUnique({
        where: { userId },
        include: PROFILE_INCLUDE,
      });
      if (existing) return { profile: existing, created: false };
      const created = await tx.talentProfile.create({
        data: { ...data, user: { connect: { id: userId } } },
      });
      await syncReadyTabs(tx, created.id);
      await recordActionConsents(tx, consents, {
        type: "TALENT_PROFILE",
        id: created.id,
      });
      const profile = await tx.talentProfile.findUniqueOrThrow({
        where: { id: created.id },
        include: PROFILE_INCLUDE,
      });
      return { profile, created: true };
    });
  }

  /**
   * N-07: the talent's block list in stored order (array_append, so the
   * newest block is last). Null when the user has no talent profile.
   */
  async findBlockedProducerIds(userId: string): Promise<string[] | null> {
    const row = await this.prisma.talentProfile.findUnique({
      where: { userId },
      select: { blockedProducers: true },
    });
    return row ? row.blockedProducers : null;
  }

  /**
   * N-07: the rows a Blocked accounts list shows. An explicit select keeps
   * contact data (website, city, the producer's user) out by construction;
   * deleted accounts are skipped.
   */
  findBlockedProducers(ids: readonly string[]): Promise<BlockedProducerRow[]> {
    return this.prisma.producerProfile.findMany({
      where: { id: { in: [...ids] }, deletedAt: null },
      select: BLOCKED_PRODUCER_SELECT,
    });
  }

  // Writes hydrate the relations the public view maps: without them the
  // mapper computes missingItems from an EMPTY media list and reports every
  // photo as missing while emitting the stored completeness — so a PATCH on
  // a finished profile answered "100% complete" and "you're missing a
  // headshot" in the same body (review finding).
  //
  // Talent profile phase (B4): one transaction that also merges the section
  // stamps into sectionsSavedAt (jsonb ||, so concurrent writes of different
  // sections both keep theirs) and recomputes the ready tabs from the
  // written row.
  update(
    id: string,
    data: Prisma.TalentProfileUpdateInput,
    opts: TalentUpdateOptions = {},
  ): Promise<TalentProfile> {
    return this.prisma.$transaction(async (tx) => {
      const stampKeys = opts.stampSections ?? [];
      if (stampKeys.length > 0) {
        const stamps = JSON.stringify(
          sectionStamps(stampKeys, opts.at ?? new Date()),
        );
        await tx.$executeRaw`
          UPDATE "TalentProfile"
          SET "sectionsSavedAt" =
                CASE WHEN jsonb_typeof("sectionsSavedAt") = 'object'
                     THEN "sectionsSavedAt" ELSE '{}'::jsonb END
                || ${stamps}::jsonb
          WHERE "id" = ${id}`;
      }
      const updated = await tx.talentProfile.update({
        where: { id },
        data,
        include: PROFILE_INCLUDE,
      });
      const readyTabs = await syncReadyTabs(tx, id);
      return readyTabs ? { ...updated, readyTabs } : updated;
    });
  }

  /**
   * B4: run `read` on one snapshot (REPEATABLE READ, read only), so a
   * ready-first page that spans both groups reads them at the same moment.
   * `search` inside runs on the transaction's client.
   */
  searchSnapshot<T>(
    read: (
      search: (filter: TalentSearchFilter) => Promise<TalentProfile[]>,
    ) => Promise<T>,
  ): Promise<T> {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        return read((filter) => this.search(filter, tx));
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        timeout: SEARCH_SNAPSHOT_TIMEOUT_MS,
        maxWait: SEARCH_SNAPSHOT_MAX_WAIT_MS,
      },
    );
  }

  /** B4: external plus On-Set credits, for the owner's live readiness. */
  async countReadinessCredits(talentId: string): Promise<number> {
    return (await countReadinessCredits(this.prisma, talentId)) ?? 0;
  }

  /**
   * Create an external credit unless the talent is already at `max`.
   * Count + create run in one transaction so concurrent adds cannot
   * overshoot the cap. Returns null when the cap is hit — the service
   * translates that into TalentExternalCreditLimitError. A credit is a
   * readiness input (B4): the ready tabs are recomputed in the same
   * transaction.
   */
  createExternalCredit(
    talentId: string,
    data: Omit<Prisma.ExternalCreditUncheckedCreateInput, "talentId">,
    max: number,
  ): Promise<ExternalCredit | null> {
    return this.prisma.$transaction(async (tx) => {
      const count = await tx.externalCredit.count({ where: { talentId } });
      if (count >= max) return null;
      const created = await tx.externalCredit.create({
        data: { ...data, talentId },
      });
      await syncReadyTabs(tx, talentId);
      return created;
    });
  }

  /**
   * Delete an external credit scoped to its owner. Returns the number of
   * rows removed — 0 means "not found or not owned" and the service 404s
   * without leaking which of the two it was.
   */
  async deleteExternalCredit(
    talentId: string,
    creditId: string,
  ): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const result = await tx.externalCredit.deleteMany({
        where: { id: creditId, talentId },
      });
      // B4: one credit fewer can take the Acting tab's credit item away.
      if (result.count > 0) await syncReadyTabs(tx, talentId);
      return result.count;
    });
  }

  /**
   * Producer-facing search. Filters on hard facets (category / gender /
   * governorate) and enforces four visibility rules:
   *   1. visibility = PUBLIC                — APPLICATIONS_ONLY + HIDDEN excluded
   *      (UX phase B3a: or VERIFIED_PRODUCERS, for a verified producer)
   *   2. talent has not blocked this producer
   *   3. minors only as minorReachableWhere allows (UX phase B7)
   *   4. soft-deleted profiles excluded
   *
   * Sort: createdAt DESC + id DESC for deterministic tie-breaking, which
   * lets cursor pagination resume from the last seen id without duplicate
   * or skipped rows when timestamps collide. Phase 2 of the talent-search
   * sprint switches the primary sort key to lastActiveAt.
   *
   * Returns one extra row beyond `limit` so the caller can derive a stable
   * `nextCursor` without a count query.
   */
  search(
    filter: TalentSearchFilter,
    db: Prisma.TransactionClient = this.prisma,
  ): Promise<TalentProfile[]> {
    const where: Prisma.TalentProfileWhereInput = {
      deletedAt: null,
      // QA 2026-11-02: a profile hidden by moderation is out of the directory.
      hiddenAt: null,
      // Tightened from `not HIDDEN` to strict PUBLIC — APPLICATIONS_ONLY
      // talents are visible to producers they've already engaged with via
      // an application, not to the open producer-search directory.
      // UX phase B3a: plus VERIFIED_PRODUCERS for a verified producer.
      visibility: { in: listedVisibilities(filter.producerVerified) },
      // Reciprocal block: talent put this producer on their block list.
      NOT: { blockedProducers: { has: filter.requestingProducerId } },
      // Name search, the age range and the minor rule sit under AND so
      // their ORs never collide. Minors only surface as minorReachableWhere
      // allows (approved guardian consent; UX phase B7: guardian-managed
      // ones to producers verified now, with the switch on). Adults are
      // unaffected.
      AND: [
        minorReachableWhere(filter.minors),
        ...(filter.nameQuery
          ? [
              {
                OR: [
                  {
                    displayName: {
                      contains: filter.nameQuery,
                      mode: "insensitive" as const,
                    },
                  },
                  {
                    stageName: {
                      contains: filter.nameQuery,
                      mode: "insensitive" as const,
                    },
                  },
                ],
              },
            ]
          : []),
        ...ageRangeWhere(filter.ageRange),
        // UX phase B3a.
        ...skillLevelsWhere(filter.skillLevels),
      ],
      // Round 4 set 3 (§1.2): MODEL finds every modeling kind, and a kind
      // also finds talents still on MODEL.
      ...(filter.category
        ? { categories: { hasSome: matchingCategories([filter.category]) } }
        : {}),
      // UX phase B3a: either list (talentGendersFound).
      ...(filter.gender
        ? { gender: { in: talentGendersFound(filter.gender) } }
        : {}),
      ...(filter.governorate ? { governorate: filter.governorate } : {}),
      ...(filter.openToTravel !== undefined
        ? { openToTravel: filter.openToTravel }
        : {}),
      // UX phase B3a: look filters.
      ...(filter.eyeColor ? { eyeColor: filter.eyeColor } : {}),
      ...(filter.hairColor ? { hairColor: filter.hairColor } : {}),
      ...(filter.build ? { build: filter.build } : {}),
      ...(filter.clothingSize ? { clothingSize: filter.clothingSize } : {}),
    };
    // Talent profile phase (B4): the ready-first order reads one readiness
    // group at a time (TalentService.search), keyset-resumed in the usual
    // order. ANDed on, so the facets above stay exactly as they are.
    const group = readinessGroupWhere(filter.readiness);
    return db.talentProfile.findMany({
      where: group ? { AND: [where, group] } : where,
      take: filter.limit + 1, // +1 to detect "has more"
      ...(filter.cursorId ? { cursor: { id: filter.cursorId }, skip: 1 } : {}),
      // Recency-of-activity beats chronological for casting — dormant
      // profiles waste producer time. id DESC tie-break keeps cursor
      // pagination stable when many talents share the same lastActiveAt.
      orderBy: [{ lastActiveAt: "desc" }, { id: "desc" }],
      include: TALENT_SEARCH_ROW_INCLUDE,
    });
  }

  /**
   * Round 4 set 3: record that the talent dismissed a one-time prompt, in one
   * guarded `array_append` (the block list's pattern), so a repeat or a race
   * leaves a single entry. False when the user has no talent profile.
   */
  async addDismissedPrompt(
    userId: string,
    prompt: TalentPrompt,
  ): Promise<boolean> {
    const profile = await this.prisma.talentProfile.findUnique({
      where: { userId },
      select: { id: true },
    });
    if (!profile) return false;
    await this.prisma.$executeRaw`
      UPDATE "TalentProfile"
      SET "dismissedPrompts" =
            array_append(COALESCE("dismissedPrompts", ARRAY[]::text[]), ${prompt}),
          "updatedAt" = NOW()
      WHERE "id" = ${profile.id}
        AND NOT (${prompt} = ANY(COALESCE("dismissedPrompts", ARRAY[]::text[])))`;
    return true;
  }
}

/** B4: the WHERE of one readiness group, keyset bound included. */
function readinessGroupWhere(
  group: ReadinessGroup | undefined,
): Prisma.TalentProfileWhereInput | null {
  if (!group) return null;
  const has: Prisma.TalentProfileWhereInput = {
    readyTabs: { has: group.tab },
  };
  const conditions: Prisma.TalentProfileWhereInput[] = [
    group.ready ? has : { NOT: has },
  ];
  if (group.after) {
    const { lastActiveAt, id } = group.after;
    conditions.push({
      OR: [
        { lastActiveAt: { lt: lastActiveAt } },
        { lastActiveAt, id: { lt: id } },
      ],
    });
  }
  return { AND: conditions };
}
