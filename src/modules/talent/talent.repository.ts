import { Injectable } from "@nestjs/common";
import {
  Prisma,
  type ExternalCredit,
  type TalentProfile,
} from "@prisma/client";

import {
  ApplicationStatuses,
  BookingStatuses,
  TALENT_COUNT_CAP,
  type BookingStatus,
  type ReadinessSectionKey,
  type TalentCountFilter,
  type TalentPrompt,
} from "@shared";

import { PrismaService } from "../../infra/prisma/prisma.service";
import { talentHasNotBlocked } from "../booking/booking-closed";
import {
  recordActionConsents,
  type ConsentWrite,
} from "../consent/consent-write";
import { minorReachableWhere, type MinorViewer } from "../guardian/minor-reach";
import { lockUserForRoleWrite } from "../referral/referral-redemption.service";

import {
  countReadinessCredits,
  sectionStamps,
  syncReadyTabs,
} from "./helpers/readiness";
import { listedVisibilities } from "./helpers/visibility";
import {
  afterSql,
  exactOnBlankableSql,
  exactSql,
  looseSql,
  orderBySql,
  orderKeys,
  searchConditions,
  withoutSql,
  type OrderPosition,
  type SearchOrder,
  type TalentSearchCriteria,
} from "./search/search-sql";
import type { BlockedProducerRow, TalentWithMedia } from "./talent.mapper";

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

/**
 * B4: limits of the search's snapshot transaction, the values
 * the block (talent-block.repository) and bulk-transition
 * (application.repository) transactions use. Prisma's defaults (2s to get a
 * connection, 5s to run) would turn a busy pool into a 500 where a plain
 * read waits for a connection.
 */
const SEARCH_SNAPSHOT_TIMEOUT_MS = 15_000;
const SEARCH_SNAPSHOT_MAX_WAIT_MS = 5_000;

/** Talent search phase: one row of a search page. */
export interface TalentSearchHit {
  readonly talent: TalentWithMedia;
  /** False on a maybe row. */
  readonly exact: boolean;
  /** Where the row sits in the page's order (the next cursor's bound). */
  readonly position: OrderPosition;
}

/** Talent search phase: a filter dropped for a zero count's suggestions. */
export interface DroppedFilter {
  readonly filter: TalentCountFilter;
  readonly value?: string;
}

/** Options of TalentRepository.update. */
export interface TalentUpdateOptions {
  /** B4: sections the write carries, stamped in sectionsSavedAt at `at`. */
  readonly stampSections?: readonly ReadinessSectionKey[];
  readonly at?: Date;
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
   * Talent search phase: up to `limit + 1` rows of the producer search from
   * just after `after` (or from the start), in `order`
   * (search/search-sql.ts). The ids and their order come from one SQL query;
   * the rows are then read with their search include. Both reads run on one
   * snapshot (REPEATABLE READ, read only), so every row is as the order saw
   * it. The extra row tells the caller there is a next page.
   */
  searchPage(
    criteria: TalentSearchCriteria,
    order: SearchOrder,
    after: OrderPosition | undefined,
    limit: number,
    now: Date = new Date(),
  ): Promise<TalentSearchHit[]> {
    const conditions = searchConditions(criteria, now);
    const keys = orderKeys(order, conditions);
    const where = order.maybe ? looseSql(conditions) : exactSql(conditions);
    const bound = after
      ? Prisma.sql` AND ${afterSql(keys, after)}`
      : Prisma.empty;
    const columns = keys.map(
      (key, i) => Prisma.sql`${key.sql} AS ${Prisma.raw(`"k${i}"`)}`,
    );
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SET TRANSACTION READ ONLY`;
        const rows = await tx.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
          SELECT ${Prisma.join(columns, ", ")},
                 ${exactOnBlankableSql(conditions)} AS "exact"
          FROM "TalentProfile" t
          WHERE ${where}${bound}
          ORDER BY ${orderBySql(keys)}
          LIMIT ${limit + 1}`);
        if (rows.length === 0) return [];
        const idKey = `k${keys.length - 1}`;
        const talents = await tx.talentProfile.findMany({
          where: { id: { in: rows.map((row) => row[idKey] as string) } },
          include: TALENT_SEARCH_ROW_INCLUDE,
        });
        const byId = new Map(talents.map((talent) => [talent.id, talent]));
        return rows.flatMap((row) => {
          const talent = byId.get(row[idKey] as string);
          if (!talent) return [];
          return [
            {
              talent,
              exact: row.exact === true,
              position: keys.map(
                (_, i) => row[`k${i}`] as number | string | Date,
              ),
            },
          ];
        });
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
        timeout: SEARCH_SNAPSHOT_TIMEOUT_MS,
        maxWait: SEARCH_SNAPSHOT_MAX_WAIT_MS,
      },
    );
  }

  /**
   * Talent search phase: where the profile `id` sits in `order`, for a
   * cursor minted before the order carried its own position (a plain `{id}`
   * cursor). Null when the profile is gone.
   */
  async searchPosition(
    criteria: TalentSearchCriteria,
    order: SearchOrder,
    id: string,
    now: Date = new Date(),
  ): Promise<OrderPosition | null> {
    const keys = orderKeys(order, searchConditions(criteria, now));
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>(
      Prisma.sql`
        SELECT ${Prisma.join(
          keys.map(
            (key, i) => Prisma.sql`${key.sql} AS ${Prisma.raw(`"k${i}"`)}`,
          ),
          ", ",
        )}
        FROM "TalentProfile" t
        WHERE t."id" = ${id}`,
    );
    if (rows.length === 0) return null;
    return keys.map((_, i) => rows[0][`k${i}`] as number | string | Date);
  }

  /**
   * Talent search phase: the live count. Exact matches and maybe
   * people, each counted up to TALENT_COUNT_CAP (the count stops reading
   * there), in one round trip.
   */
  async countMatches(
    criteria: TalentSearchCriteria,
    now: Date = new Date(),
  ): Promise<{ exact: number; maybe: number }> {
    const conditions = searchConditions(criteria, now);
    const blankable = conditions.some((c) => c.blank);
    const maybe = blankable
      ? Prisma.sql`(SELECT count(*)::int FROM (SELECT 1 FROM "TalentProfile" t WHERE ${looseSql(conditions)} AND NOT ${exactOnBlankableSql(conditions)} LIMIT ${TALENT_COUNT_CAP}) m)`
      : Prisma.sql`0`;
    const [row] = await this.prisma.$queryRaw<
      { exact: number; maybe: number }[]
    >(
      Prisma.sql`
        SELECT
          (SELECT count(*)::int FROM (SELECT 1 FROM "TalentProfile" t WHERE ${exactSql(conditions)} LIMIT ${TALENT_COUNT_CAP}) e) AS "exact",
          ${maybe} AS "maybe"`,
    );
    return { exact: row.exact, maybe: row.maybe };
  }

  /**
   * Talent search phase: the exact count with each of `drops` left out, one
   * at a time, in their order, each at most TALENT_COUNT_CAP. One round trip;
   * each count is a subquery of its own, so it uses the indexes its filters
   * allow and stops reading at the cap.
   */
  async countWithout(
    criteria: TalentSearchCriteria,
    drops: readonly DroppedFilter[],
    now: Date = new Date(),
  ): Promise<number[]> {
    if (drops.length === 0) return [];
    const conditions = searchConditions(criteria, now);
    const counts = drops.map(
      (drop, i) =>
        Prisma.sql`(SELECT count(*)::int FROM (SELECT 1 FROM "TalentProfile" t WHERE ${withoutSql(conditions, drop)} LIMIT ${TALENT_COUNT_CAP}) d) AS ${Prisma.raw(`"c${i}"`)}`,
    );
    const [row] = await this.prisma.$queryRaw<Record<string, number>[]>(
      Prisma.sql`SELECT ${Prisma.join(counts, ", ")}`,
    );
    return drops.map((_, i) => row[`c${i}`] ?? 0);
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
