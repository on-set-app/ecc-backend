import { Injectable } from "@nestjs/common";
import {
  Prisma,
  type Application,
  type ApplicationStatus,
  type BookingCancelReason,
  type MediaAsset,
} from "@prisma/client";

import { PrismaService } from "../../infra/prisma/prisma.service";
import { talentHasNotBlocked } from "../booking/booking-closed";
import {
  recordActionConsents,
  type ConsentWrite,
} from "../consent/consent-write";

import type { ApplicationWithEmbeds } from "./application.mapper";

import { countSkillHits, type ApplicantSort } from "@shared";

export interface RoleForApply {
  readonly id: string;
  readonly closedAt: Date | null;
  readonly ageGroup: string | null;
  readonly ageMin: number | null;
  readonly ageMax: number | null;
  readonly project: {
    readonly status: string;
    readonly shootEnd: Date | null;
    readonly applyDeadline: Date | null;
    readonly deletedAt: Date | null;
    readonly hiddenAt: Date | null;
    readonly producer: {
      readonly deletedAt: Date | null;
      readonly hiddenAt: Date | null;
      readonly user: {
        readonly deletedAt: Date | null;
        readonly suspendedAt: Date | null;
      };
    };
  };
}

export interface ListForProducerFilter {
  readonly projectId: string;
  readonly statuses: readonly ApplicationStatus[];
  /** ON-SET Phase 9 — narrow to one role on the project. */
  readonly roleId?: string;
  readonly cursorId?: string;
  readonly limit: number;
  readonly sort: ApplicantSort;
  /**
   * Round 4 simplification 02: leave out talents who have blocked this
   * producer. Set for the Booked folder only, so it lists what the booked
   * count counts (a blocked pair's bookings do not count as booked).
   */
  readonly excludeBlockedBy?: string;
  /**
   * UX phase B6: a team member's own producer profile. Talents who blocked
   * it are out of that member's sight, so every folder leaves them out.
   */
  readonly hiddenFromMember?: string;
}

// =============================================================================
// Applicant ordering (ON-SET Phase 6) — anti-pay-to-win.
// -----------------------------------------------------------------------------
// ⚠️ The ranking inputs are, exhaustively:
//
//      1. identity verification   (has a human checked who this person is)
//      2. required-skill overlap  (how much of the brief they match)
//      3. preferred-skill overlap (the softer half of the same question)
//      4. application recency, OLDEST first
//
// No payment, plan tier, promotion or spend signal may be added to this
// array — not "as a tiebreak", not "behind a flag". If a future phase sells
// placement, it belongs in a separately labelled surface that a producer can
// see is paid for, not blended into the order they believe is merit-based.
//
// Oldest-first is the deliberate part: it rewards the applicant who has been
// waiting rather than burying them under whoever applied this morning.
// =============================================================================
//
// Key 1 is a yes/no, and is applied by querying the verified group before the
// unverified one (see listForProducer). It used to be an ORDER BY on the
// verification TIMESTAMP, which is unique per person, so among verified
// applicants keys 2-4 never broke a tie: whoever verified most recently came
// first (QA 2026-11-02). Prisma cannot order by an IS NOT NULL expression,
// hence the two queries.
//
// TRUST_TIEBREAK is keys 2-4, applied within each group.
const TRUST_TIEBREAK: Prisma.ApplicationOrderByWithRelationInput[] = [
  // ON-SET Phase 9: skill overlap, BELOW verification and above nothing but
  // recency. It is a tiebreak — how well someone matches the brief must
  // never outrank having proved who they are.
  { requiredSkillHits: "desc" },
  { preferredSkillHits: "desc" },
  { createdAt: "asc" },
  { id: "asc" },
];

/** Pre-Phase-6 recency order, kept so producers mid-casting can switch back. */
const NEWEST_ORDER: Prisma.ApplicationOrderByWithRelationInput[] = [
  { createdAt: "desc" },
  { id: "desc" },
];

/**
 * Shared embed shape for every read that feeds toApplicationView. The
 * talent preview only ever projects the primary headshot, so the media
 * include is narrowed to that single row — including the full gallery
 * per application was the hottest part of the list queries.
 */
const APPLICATION_EMBEDS = {
  role: { include: { project: true } },
  // 0..1 by the unique applicationId — one index probe per row.
  thread: { select: { id: true } },
  talent: {
    include: {
      mediaAssets: {
        where: { deletedAt: null, isPrimary: true, kind: "IMAGE" },
        take: 1,
      },
      // Update 5: an erased account's application reads as a deleted
      // account (toTalentPreview).
      user: { select: { erasedAt: true } },
    },
  },
} satisfies Prisma.ApplicationInclude;

/**
 * The application's current booking, for `activeBookingId`: the latest one
 * that is not DECLINED (a declined offer is decoupled; the producer may issue
 * a new one). One probe per row on Booking(applicationId).
 */
const ACTIVE_BOOKING = {
  // Update 5: an offer on hold (its producer deleted their account less
  // than 7 days ago) is nobody's current booking until it comes back.
  where: { status: { not: "DECLINED" }, heldAt: null },
  orderBy: { issuedAt: "desc" },
  take: 1,
  select: { id: true, status: true },
} satisfies Prisma.Application$bookingsArgs;

/**
 * Interactive-transaction budget for a bulk transition. The work is a fixed
 * four statements, but Prisma's 5 s default is tight on a remote database
 * under lock contention; waiting longer for a connection than this is
 * better reported as a failure than queued behind.
 */
const BULK_TRANSITION_TIMEOUT_MS = 15_000;
const BULK_TRANSITION_MAX_WAIT_MS = 5_000;

export interface TransitionOptions {
  /**
   * Cancel the application's ISSUED offers in the same transaction, recorded
   * as cancelled by this side (Booking.cancelReasonCode: TALENT for a
   * withdrawal, PRODUCER for a reject or un-shortlist). Null leaves them.
   */
  readonly offersCancelledBy: BookingCancelReason | null;
}

export interface TransitionResult {
  readonly application: ApplicationWithEmbeds;
  readonly cancelledBookingIds: string[];
}

/**
 * One status-guarded move inside an open transaction. Shared by the single
 * and the bulk transition so both write exactly the same rows.
 */
async function transitionInTx(
  tx: Prisma.TransactionClient,
  id: string,
  from: readonly ApplicationStatus[],
  to: ApplicationStatus,
  opts: TransitionOptions,
): Promise<TransitionResult | null> {
  const moved = await tx.application.updateMany({
    where: { id, status: { in: [...from] } },
    data: { status: to },
  });
  if (moved.count === 0) return null;
  let cancelledBookingIds: string[] = [];
  if (opts.offersCancelledBy) {
    const issued = await tx.booking.findMany({
      where: { applicationId: id, status: "ISSUED" },
      select: { id: true },
    });
    cancelledBookingIds = issued.map((b) => b.id);
    await tx.booking.updateMany({
      where: { id: { in: cancelledBookingIds }, status: "ISSUED" },
      data: {
        status: "CANCELLED",
        cancelledAt: new Date(),
        cancelReasonCode: opts.offersCancelledBy,
      },
    });
  }
  const application = await tx.application.findUniqueOrThrow({
    where: { id },
    include: APPLICATION_EMBEDS,
  });
  return { application, cancelledBookingIds };
}

@Injectable()
export class ApplicationRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Find by id with both sides of the join already loaded — every consumer
   * needs the role+project (for ownership/state checks) and the talent
   * profile (for the producer-side preview). One query, no N+1 surprises.
   *
   * Sprint 5: also pulls the latest non-DECLINED booking so the mapper can
   * surface `activeBookingId` (and its `activeBookingStatus`) to the wire
   * view. Limit 1, ordered by
   * issuedAt desc — DECLINED bookings are filtered because the talent
   * declined that specific offer; producer can issue a new one and the
   * application's "current booking" should point to that new offer.
   */
  findById(id: string): Promise<ApplicationWithEmbeds | null> {
    return this.prisma.application.findUnique({
      where: { id },
      include: {
        ...APPLICATION_EMBEDS,
        bookings: ACTIVE_BOOKING,
      },
    });
  }

  /**
   * First-look stamp for one application. Idempotent: the null predicate
   * keeps the original time when the producer opens it again.
   */
  async markSeen(id: string, seenAt: Date): Promise<void> {
    await this.prisma.application.updateMany({
      where: { id, producerSeenAt: null },
      data: { producerSeenAt: seenAt },
    });
  }

  /** Existence check for the unique-pair guard before insert. */
  findByRoleAndTalent(
    roleId: string,
    talentId: string,
  ): Promise<Application | null> {
    return this.prisma.application.findUnique({
      where: { roleId_talentId: { roleId, talentId } },
    });
  }

  /**
   * The role's skill lists, for scoring an application at apply time.
   * Separate from findRoleForApply so that projection stays the tiny one it
   * documents itself as being.
   */
  findRoleSkills(
    roleId: string,
  ): Promise<{ requiredSkills: string[]; preferredSkills: string[] } | null> {
    return this.prisma.role.findUnique({
      where: { id: roleId },
      select: { requiredSkills: true, preferredSkills: true },
    });
  }

  /**
   * Round 4 simplification 02: the producer who owns the role, for the
   * apply-time block check. Null when the role does not exist.
   */
  async findRoleProducerId(roleId: string): Promise<string | null> {
    const role = await this.prisma.role.findUnique({
      where: { id: roleId },
      select: { project: { select: { producerId: true } } },
    });
    return role?.project.producerId ?? null;
  }

  /**
   * Re-score a talent's live applications after they edit their own skills.
   *
   * The role side cannot go stale — `updateRole` is DRAFT-only, and a DRAFT
   * project has no applications — so this is the only drift there is. It
   * matters because the drift runs against the weaker party: a talent who
   * adds a skill they genuinely have would otherwise keep ranking as though
   * they had not, invisibly, on every application already sent.
   *
   * Bounded by the talent's own live applications, which is tens of rows.
   * Only changed rows are written.
   */
  async recomputeSkillHitsForTalent(
    talentId: string,
    skills: readonly string[],
    liveStatuses: readonly ApplicationStatus[],
  ): Promise<number> {
    const rows = await this.prisma.application.findMany({
      where: { talentId, status: { in: [...liveStatuses] } },
      select: {
        id: true,
        requiredSkillHits: true,
        preferredSkillHits: true,
        role: { select: { requiredSkills: true, preferredSkills: true } },
      },
    });
    const stale = rows
      .map((row) => ({ row, hits: countSkillHits(row.role, skills) }))
      .filter(
        ({ row, hits }) =>
          row.requiredSkillHits !== hits.requiredSkillHits ||
          row.preferredSkillHits !== hits.preferredSkillHits,
      );
    if (stale.length === 0) return 0;
    await this.prisma.$transaction(
      stale.map(({ row, hits }) =>
        this.prisma.application.update({ where: { id: row.id }, data: hits }),
      ),
    );
    return stale.length;
  }

  /**
   * Q2.8 (QA P-26): the role side CAN go stale now — live roles are editable
   * (decision G) and the seed builds roles after applications. Re-score every
   * live application on the role against its current skill lists.
   */
  async recomputeSkillHitsForRole(
    roleId: string,
    liveStatuses: readonly ApplicationStatus[],
  ): Promise<number> {
    const role = await this.prisma.role.findUnique({
      where: { id: roleId },
      select: { requiredSkills: true, preferredSkills: true },
    });
    if (!role) return 0;
    const rows = await this.prisma.application.findMany({
      where: { roleId, status: { in: [...liveStatuses] } },
      select: {
        id: true,
        requiredSkillHits: true,
        preferredSkillHits: true,
        talent: { select: { skills: true } },
      },
    });
    const stale = rows
      .map((row) => ({ row, hits: countSkillHits(role, row.talent.skills) }))
      .filter(
        ({ row, hits }) =>
          row.requiredSkillHits !== hits.requiredSkillHits ||
          row.preferredSkillHits !== hits.preferredSkillHits,
      );
    if (stale.length === 0) return 0;
    await this.prisma.$transaction(
      stale.map(({ row, hits }) =>
        this.prisma.application.update({ where: { id: row.id }, data: hits }),
      ),
    );
    return stale.length;
  }

  /**
   * Read the minimum role+project shape needed by ApplicationService.apply
   * to decide if the role is open. Lives in this repo (vs the project
   * module's RoleRepository) so the application module stays self-
   * contained — no circular dep on ProjectModule, which would itself
   * pull in RoleRepository's race-resistant updateMany guards we don't
   * need here.
   */
  findRoleForApply(roleId: string): Promise<RoleForApply | null> {
    return this.prisma.role.findUnique({
      where: { id: roleId },
      select: {
        id: true,
        closedAt: true,
        ageGroup: true,
        ageMin: true,
        ageMax: true,
        project: {
          select: {
            status: true,
            shootEnd: true,
            applyDeadline: true,
            deletedAt: true,
            hiddenAt: true,
            producer: {
              select: {
                deletedAt: true,
                hiddenAt: true,
                user: { select: { deletedAt: true, suspendedAt: true } },
              },
            },
          },
        },
      },
    });
  }

  /**
   * UX phase B5: the apply screen's ticks are stored in the same transaction.
   * Without ticks (old builds) it is the plain create it always was.
   */
  create(
    data: Prisma.ApplicationCreateInput,
    consents: ConsentWrite,
  ): Promise<ApplicationWithEmbeds> {
    if (consents.items.length === 0) {
      return this.prisma.application.create({
        data,
        include: APPLICATION_EMBEDS,
      });
    }
    return this.prisma.$transaction(async (tx) => {
      const created = await tx.application.create({
        data,
        include: APPLICATION_EMBEDS,
      });
      await recordActionConsents(tx, consents, {
        type: "APPLICATION",
        id: created.id,
      });
      return created;
    });
  }

  /**
   * Status-guarded transition: moves the application only if it is still in
   * one of `from`. Returns null when it was not, so N parallel requests have
   * exactly one winner (QA 2026-11-02).
   *
   * With `offersCancelledBy`, any ISSUED offer on the application is
   * cancelled in the same transaction. An offer must not outlive the
   * shortlist it was made from: a withdrawn, rejected or un-shortlisted
   * application used to keep a live offer that the talent could still
   * accept, which flipped it straight to BOOKED.
   *
   * Lock order matches BookingRepository (Application → Booking), so this
   * queues behind a concurrent accept rather than deadlocking with it.
   */
  async transition(
    id: string,
    from: readonly ApplicationStatus[],
    to: ApplicationStatus,
    opts: TransitionOptions,
  ): Promise<TransitionResult | null> {
    return this.prisma.$transaction((tx) =>
      transitionInTx(tx, id, from, to, opts),
    );
  }

  /**
   * `transition` for several applications in ONE transaction (bulk "Not
   * this time"), in a fixed number of round trips whatever the batch size:
   *
   *   1. lock the rows still in `from` (`SELECT … FOR UPDATE`, id order, so
   *      two overlapping bulk requests cannot deadlock),
   *   2. one guarded `updateMany` over exactly those rows,
   *   3. one read and one write for their ISSUED offers.
   *
   * The lock is what makes the result honest: a row a talent withdrew (or
   * an accept booked) after the caller's read is not locked, not moved and
   * absent from the result, so the service reports it SKIPPED. The embeds
   * are read after the commit, outside the transaction.
   *
   * Lock order matches BookingRepository (Application → Booking).
   */
  async transitionMany(
    ids: readonly string[],
    from: readonly ApplicationStatus[],
    to: ApplicationStatus,
    opts: TransitionOptions,
  ): Promise<TransitionResult[]> {
    if (ids.length === 0 || from.length === 0) return [];
    const { movedIds, cancelled } = await this.prisma.$transaction(
      async (tx) => {
        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "Application"
          WHERE "id" IN (${Prisma.join([...ids])})
            AND "status"::text IN (${Prisma.join([...from])})
          ORDER BY "id"
          FOR UPDATE`;
        const lockedIds = locked.map((row) => row.id);
        if (lockedIds.length === 0) {
          return { movedIds: [] as string[], cancelled: [] };
        }
        await tx.application.updateMany({
          where: { id: { in: lockedIds }, status: { in: [...from] } },
          data: { status: to },
        });
        let issued: { id: string; applicationId: string }[] = [];
        if (opts.offersCancelledBy) {
          issued = await tx.booking.findMany({
            where: { applicationId: { in: lockedIds }, status: "ISSUED" },
            select: { id: true, applicationId: true },
          });
          if (issued.length > 0) {
            await tx.booking.updateMany({
              where: { id: { in: issued.map((b) => b.id) }, status: "ISSUED" },
              data: {
                status: "CANCELLED",
                cancelledAt: new Date(),
                cancelReasonCode: opts.offersCancelledBy,
              },
            });
          }
        }
        return { movedIds: lockedIds, cancelled: issued };
      },
      {
        timeout: BULK_TRANSITION_TIMEOUT_MS,
        maxWait: BULK_TRANSITION_MAX_WAIT_MS,
      },
    );
    if (movedIds.length === 0) return [];
    const applications = await this.prisma.application.findMany({
      where: { id: { in: movedIds } },
      include: APPLICATION_EMBEDS,
    });
    return applications.map((application) => ({
      application,
      cancelledBookingIds: cancelled
        .filter((b) => b.applicationId === application.id)
        .map((b) => b.id),
    }));
  }

  /**
   * Several applications with the same embeds as `findById` (bulk
   * ownership check). Missing ids are simply absent from the result.
   */
  findManyByIds(ids: readonly string[]): Promise<ApplicationWithEmbeds[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return this.prisma.application.findMany({
      where: { id: { in: [...ids] } },
      include: {
        ...APPLICATION_EMBEDS,
        bookings: ACTIVE_BOOKING,
      },
    });
  }

  /**
   * The talent's media rows behind an application's selectedMediaIds, for
   * the owning producer's detail read. Scoped to the applicant's own,
   * non-deleted assets: an id the talent later deleted drops out rather than
   * resolving to a dead link.
   */
  findSelectedMedia(
    talentId: string,
    mediaIds: readonly string[],
  ): Promise<MediaAsset[]> {
    if (mediaIds.length === 0) return Promise.resolve([]);
    return this.prisma.mediaAsset.findMany({
      // UX phase B3b: gallery kinds only, so no applicant view (read by
      // builds that know only IMAGE and VIDEO) lists the AUDIO voice sample.
      where: {
        id: { in: [...mediaIds] },
        talentId,
        deletedAt: null,
        kind: { in: ["IMAGE", "VIDEO"] },
      },
    });
  }

  /**
   * Talent-side: own applications, newest first. Cursor pagination via
   * the compound index (talentId, status, createdAt). Returns +1 row so
   * the service can derive a stable nextCursor without a count query.
   * Carries the current booking: the app has no talent-side
   * GET /applications/:id, so its application screen opens the offer or
   * booking from this list's `activeBookingId`.
   */
  listForTalent(
    talentId: string,
    cursorId: string | undefined,
    limit: number,
  ): Promise<ApplicationWithEmbeds[]> {
    return this.prisma.application.findMany({
      where: { talentId },
      take: limit + 1,
      ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: { ...APPLICATION_EMBEDS, bookings: ACTIVE_BOOKING },
    });
  }

  /**
   * Producer-side: applications across a project's roles, or one role of it,
   * filtered by status (folder). The status filter is `in` so one folder can
   * map to several statuses ("No" = REJECTED + WITHDRAWN).
   */
  async listForProducer(
    filter: ListForProducerFilter,
  ): Promise<ApplicationWithEmbeds[]> {
    const blockedBy = [filter.excludeBlockedBy, filter.hiddenFromMember].filter(
      (id): id is string => id !== undefined,
    );
    const where: Prisma.ApplicationWhereInput = {
      // projectId stays in the predicate even when roleId narrows it — a
      // roleId from another project must match nothing, not silently
      // widen the query to someone else's applicants.
      role: { projectId: filter.projectId },
      // Update 5: an application on hold (its talent deleted their account
      // less than 7 days ago) is not listed until it comes back.
      heldAt: null,
      ...(filter.roleId ? { roleId: filter.roleId } : {}),
      ...(filter.statuses.length > 0
        ? { status: { in: [...filter.statuses] } }
        : {}),
      // In AND, not under `talent`: the TRUST groups below spread their own
      // `talent` filter over this object.
      ...(blockedBy.length > 0
        ? { AND: blockedBy.map((id) => ({ talent: talentHasNotBlocked(id) })) }
        : {}),
    };
    const take = filter.limit + 1;
    // Both orders end in a unique tiebreak on id, which is what makes
    // cursor pagination stable — without it, ties would let a row appear
    // on two consecutive pages or on neither.
    const page = (
      groupWhere: Prisma.ApplicationWhereInput,
      orderBy: Prisma.ApplicationOrderByWithRelationInput[],
      count: number,
      cursorId: string | undefined,
    ): Promise<ApplicationWithEmbeds[]> =>
      this.prisma.application.findMany({
        where: { ...where, ...groupWhere },
        take: count,
        ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
        orderBy,
        include: APPLICATION_EMBEDS,
      });

    if (filter.sort === "NEWEST") {
      return page({}, NEWEST_ORDER, take, filter.cursorId);
    }

    // TRUST: the verified group, then the unverified one. A cursor sits in
    // exactly one group; a page that starts in the verified group spills
    // into the unverified group from its first row.
    const cursorInVerified =
      filter.cursorId === undefined ||
      (await this.isVerifiedApplicant(filter.cursorId));
    const verified = cursorInVerified
      ? await page(
          { talent: { idVerifiedAt: { not: null } } },
          TRUST_TIEBREAK,
          take,
          filter.cursorId,
        )
      : [];
    if (verified.length >= take) return verified;
    const unverified = await page(
      { talent: { idVerifiedAt: null } },
      TRUST_TIEBREAK,
      take - verified.length,
      cursorInVerified ? undefined : filter.cursorId,
    );
    return [...verified, ...unverified];
  }

  /** Which TRUST group a cursor row belongs to (a vanished row: verified). */
  private async isVerifiedApplicant(applicationId: string): Promise<boolean> {
    const row = await this.prisma.application.findUnique({
      where: { id: applicationId },
      select: { talent: { select: { idVerifiedAt: true } } },
    });
    return row === null || row.talent.idVerifiedAt !== null;
  }
}
