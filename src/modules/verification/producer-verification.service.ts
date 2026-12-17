import { Injectable, Logger } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { Prisma, type ProducerProfile } from "@prisma/client";

import {
  Events,
  isVerificationTalentKind,
  PRODUCER_ACCOUNT_GROUPS,
  PRODUCER_REQUIRED_KINDS,
  PRODUCER_VERIFICATION_REMINDER_DAYS,
  PRODUCER_VERIFICATION_SET_WINDOW_DAYS,
  producerAccountGroup,
  ProducerEntityTypeValues,
  producerRequirementOf,
  type ProducerEntityType,
  type ProducerVerificationExpiryPayload,
  type ProducerVerificationSummary,
  type VerificationDecidedPayload,
  type VerificationKind,
  VERIFICATION_PRODUCER_KINDS,
  VERIFICATION_TALENT_KINDS,
} from "@shared";

import { emitSettled } from "../../common/events/emit-settled";
import {
  ProducerProfileRequiredError,
  VerificationAlreadyApprovedError,
  VerificationPendingExistsError,
} from "../../common/errors/domain-errors";
import { PrismaService } from "../../infra/prisma/prisma.service";

import {
  approvalEndFor,
  daysUntil,
  decideRecompute,
  isApprovalLive,
  isCurrentApproval,
  isPartialApproval,
  isStandingApproval,
  renewalOpensAt,
  staleApprovalSince,
  summarize,
  type PolicyProfile,
  type PolicyRow,
  type RecomputeOutcome,
  type RecomputeReason,
} from "./producer-verification.policy";
import { lockVerificationsOf, VERIFICATION_LOCK_TX } from "./verification-lock";

// =============================================================================
// ProducerVerificationService (round 4 set 2) — the producer's business
// verification as one case: the live summary, the approval bookkeeping after
// a decision or an entityType change, and the expiry sweep.
// -----------------------------------------------------------------------------
// The rules are in producer-verification.policy.ts. This class only loads
// rows, takes the per-user lock and writes what the policy decided.
//
// Grant / renewal: the badge goes on for 12 months from now, the rows it was
// granted on carry the end date, and the previous cycle's APPROVED rows for
// the same requirements become EXPIRED (superseded). Since 2026-12-17 the
// requirement is the national ID alone (a company's REPRESENTATIVE_ID, an
// individual's NATIONAL_ID); optional documents are reviewed but never
// grant, renew or get superseded.
//
// Expiry: an approval lasts 12 months. At the end the cron takes the badge
// off (verified = false), marks the cycle's APPROVED rows EXPIRED and sends
// one "expired" notice; verifiedAt / verificationExpiresAt are kept, which is
// how "ever approved" (EXPIRED vs NOT_SUBMITTED) is told apart. "Expires
// soon" goes out 30 and 7 days before, once each per cycle.
// =============================================================================

const MS_PER_DAY = 86_400_000;

const POLICY_ROW_SELECT = {
  id: true,
  kind: true,
  status: true,
  createdAt: true,
  reviewedAt: true,
} satisfies Prisma.VerificationSelect;

export type ProducerVerificationFacts = {
  readonly producerId: string;
  readonly entityType: ProducerEntityType;
  readonly summary: ProducerVerificationSummary;
};

@Injectable()
export class ProducerVerificationService {
  private readonly logger = new Logger(ProducerVerificationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventEmitter2,
  ) {}

  /** GET /v1/verifications/me/summary. */
  async summaryForUser(
    userId: string,
    now: Date = new Date(),
  ): Promise<ProducerVerificationSummary> {
    const profile = await this.prisma.producerProfile.findFirst({
      where: { userId, deletedAt: null },
    });
    if (!profile) {
      throw new ProducerProfileRequiredError(
        "Producer profile required",
        "Create your producer profile before verifying it.",
      );
    }
    return summarize(profile, await this.rowsOf(this.prisma, userId), now);
  }

  /** The publish gate and the project review read this. */
  async summaryForProducer(
    producerId: string,
    now: Date = new Date(),
  ): Promise<ProducerVerificationSummary> {
    const profile = await this.prisma.producerProfile.findUniqueOrThrow({
      where: { id: producerId },
    });
    return summarize(
      profile,
      await this.rowsOf(this.prisma, profile.userId),
      now,
    );
  }

  /** The admin verification queue: one query for every listed producer. */
  async factsForUsers(
    userIds: readonly string[],
    now: Date = new Date(),
  ): Promise<Map<string, ProducerVerificationFacts>> {
    const ids = [...new Set(userIds)];
    if (ids.length === 0) return new Map();
    const [profiles, rows] = await Promise.all([
      this.prisma.producerProfile.findMany({ where: { userId: { in: ids } } }),
      this.prisma.verification.findMany({
        where: { userId: { in: ids } },
        select: { ...POLICY_ROW_SELECT, userId: true },
      }),
    ]);
    const facts = new Map<string, ProducerVerificationFacts>();
    for (const profile of profiles) {
      const own = rows.filter((row) => row.userId === profile.userId);
      facts.set(profile.userId, {
        producerId: profile.id,
        entityType: profile.entityType,
        summary: summarize(profile, own, now),
      });
    }
    return facts;
  }

  /**
   * May this producer file `kind` now? Call inside the transaction that will
   * create the row, under `lockVerificationsOf(userId)`.
   *
   *   - one PENDING row per requirement, one per kind otherwise (since
   *     2026-12-17 every requirement is a single kind, so one per kind) →
   *     VERIFICATION_PENDING_EXISTS;
   *   - a required kind whose requirement is already met by a current
   *     approval → VERIFICATION_ALREADY_APPROVED. When the live approval
   *     rests on it, until renewal opens 30 days before the end
   *     (params.renewableFrom); otherwise (an approval toward a set still
   *     being completed) renewableFrom is null. An approval that no longer
   *     counts — decided more than 90 days ago, or from a cycle that is
   *     over — does not stand in the way.
   * Optional and legacy kinds can be re-filed whenever nothing is pending.
   */
  async assertMayFileInTx(
    tx: Prisma.TransactionClient,
    userId: string,
    profile: PolicyProfile,
    kind: VerificationKind,
    now: Date = new Date(),
  ): Promise<void> {
    const requirement = producerRequirementOf(profile.entityType, kind);
    const kinds: readonly string[] = requirement ?? [kind];
    const rows = await tx.verification.findMany({
      where: { userId, kind: { in: [...kinds] } },
      select: POLICY_ROW_SELECT,
    });
    if (rows.some((row) => row.status === "PENDING")) {
      throw new VerificationPendingExistsError(
        "A verification request is already pending review",
      );
    }
    if (!requirement) return;
    if (!rows.some((row) => isCurrentApproval(row, profile, now))) return;
    const opensAt = rows.some((row) => isStandingApproval(row, profile, now))
      ? renewalOpensAt(profile)
      : null;
    throw new VerificationAlreadyApprovedError(
      "Document already approved",
      opensAt
        ? `This document is already approved. You can renew it from ${opensAt.toISOString().slice(0, 10)}.`
        : "This document is already approved.",
      { kind, renewableFrom: opensAt?.toISOString() ?? null },
    );
  }

  /**
   * Apply the approval bookkeeping inside the caller's transaction, which
   * must already hold `lockVerificationsOf(userId)`, and return what the
   * policy decided. A user with no producer profile is a no-op.
   */
  async recomputeInTx(
    tx: Prisma.TransactionClient,
    userId: string,
    reason: RecomputeReason,
    now: Date = new Date(),
  ): Promise<RecomputeOutcome> {
    const profile = await tx.producerProfile.findFirst({
      where: { userId, deletedAt: null },
    });
    if (!profile) return { action: "NONE" };
    const outcome = decideRecompute(
      profile,
      await this.rowsOf(tx, userId),
      now,
      reason,
    );
    await this.apply(tx, profile, outcome, now);
    return outcome;
  }

  /**
   * The bookkeeping after an admin approved one of this producer's rows
   * (inside approve's transaction, under the user's lock), and which notice
   * the producer gets:
   *   - incomplete: the "partly approved" one — anything that did not grant
   *     or renew the badge while the producer is not approved, and a
   *     required document that did not complete a renewal while it is;
   *   - renewal (with incomplete): the producer is approved, so the notice
   *     is about renewing, not about becoming verified.
   */
  async afterApprovalInTx(
    tx: Prisma.TransactionClient,
    userId: string,
    kind: VerificationKind,
    now: Date = new Date(),
  ): Promise<{
    readonly action: RecomputeOutcome["action"];
    readonly incomplete: boolean;
    readonly renewal: boolean;
  }> {
    const profile = await tx.producerProfile.findFirst({
      where: { userId, deletedAt: null },
    });
    if (!profile) return { action: "NONE", incomplete: false, renewal: false };
    const outcome = decideRecompute(
      profile,
      await this.rowsOf(tx, userId),
      now,
      "DECISION",
    );
    await this.apply(tx, profile, outcome, now);
    const incomplete =
      outcome.action !== "GRANT" && isPartialApproval(profile, kind, now);
    return {
      action: outcome.action,
      incomplete,
      renewal: incomplete && isApprovalLive(profile, now),
    };
  }

  /** recomputeInTx in its own transaction, under the user's lock. */
  async recompute(
    userId: string,
    reason: RecomputeReason,
    now: Date = new Date(),
  ): Promise<RecomputeOutcome["action"]> {
    return this.prisma.$transaction(async (tx) => {
      await lockVerificationsOf(tx, userId);
      return (await this.recomputeInTx(tx, userId, reason, now)).action;
    }, VERIFICATION_LOCK_TX);
  }

  /**
   * Rollout window: the previous revision keeps serving for a while after
   * the migration has run, and an approval there sets `verified = true` with
   * no dates (a badge that would never expire). Date every such producer:
   * approved at the latest decision on any APPROVED producer document (the
   * previous revision approves whatever kind it is shown, set-2 kinds
   * included), else the profile's updatedAt; ending 12 months later;
   * approved as its current entityType; those approved rows carry the end.
   * The migration's Q7 backfill reads only the pre-set-2 kinds, the only
   * ones that exist when it runs, so the two agree. Idempotent — only rows
   * still undated match, re-checked under the row lock, so a grant that
   * lands first wins. Returns how many producers were dated.
   */
  async normaliseUndatedApprovals(): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const kinds = Prisma.join([...VERIFICATION_PRODUCER_KINDS]);
      const dated = await tx.$queryRaw<
        { id: string; userId: string; verificationExpiresAt: Date }[]
      >`
        UPDATE "ProducerProfile" p
        SET "verifiedAt" = COALESCE(
              p."verifiedAt",
              (SELECT MAX(COALESCE(v."reviewedAt", v."createdAt"))
               FROM "Verification" v
               WHERE v."userId" = p."userId"
                 AND v."status" = 'APPROVED'
                 AND v."kind" IN (${kinds})),
              p."updatedAt"),
            "verificationExpiresAt" = COALESCE(
              p."verifiedAt",
              (SELECT MAX(COALESCE(v."reviewedAt", v."createdAt"))
               FROM "Verification" v
               WHERE v."userId" = p."userId"
                 AND v."status" = 'APPROVED'
                 AND v."kind" IN (${kinds})),
              p."updatedAt") + interval '12 months',
            "verifiedEntityType" = COALESCE(p."verifiedEntityType", p."entityType")
        WHERE p."verified" = true
          AND p."verificationExpiresAt" IS NULL
        RETURNING p."id", p."userId", p."verificationExpiresAt"`;
      for (const profile of dated) {
        await tx.verification.updateMany({
          where: {
            userId: profile.userId,
            status: "APPROVED",
            expiresAt: null,
            kind: { in: [...VERIFICATION_PRODUCER_KINDS] },
          },
          data: { expiresAt: profile.verificationExpiresAt },
        });
        this.logger.log(
          `Producer ${profile.id}: dated an approval the previous revision granted`,
        );
      }
      return dated.length;
    });
  }

  /**
   * Rollout window, entityType: the previous revision creates every profile
   * as COMPANY (the column default) and changes companyType without
   * touching entityType, so an independent professional can sit at
   * COMPANY. For an unverified profile whose companyType is one of the four
   * account groups, set entityType to the group's (owner Q2) and run the
   * same bookkeeping as that change made in the app (a grant when the
   * approvals on file already cover the new type). A verified profile keeps
   * its type: changing it could take the badge away. Idempotent — only a
   * mismatched profile matches, re-checked under the user's lock. Bounded
   * per pass; returns how many profiles changed.
   */
  async normaliseEntityTypes(
    limit: number,
    now: Date = new Date(),
  ): Promise<number> {
    const mismatched = PRODUCER_ACCOUNT_GROUPS.map((group) => ({
      companyType: group.value,
      entityType: { not: group.entityType },
    }));
    const candidates = await this.prisma.producerProfile.findMany({
      where: { deletedAt: null, verified: false, OR: mismatched },
      select: { id: true, userId: true, companyType: true },
      orderBy: { id: "asc" },
      take: limit,
    });
    let changed = 0;
    for (const candidate of candidates) {
      const entityType = producerAccountGroup(
        candidate.companyType,
      )?.entityType;
      if (!entityType) continue;
      const done = await this.prisma.$transaction(async (tx) => {
        await lockVerificationsOf(tx, candidate.userId);
        const { count } = await tx.producerProfile.updateMany({
          where: {
            id: candidate.id,
            deletedAt: null,
            verified: false,
            companyType: candidate.companyType,
            entityType: { not: entityType },
          },
          data: { entityType },
        });
        if (count === 0) return false;
        await this.recomputeInTx(
          tx,
          candidate.userId,
          "ENTITY_TYPE_CHANGED",
          now,
        );
        return true;
      }, VERIFICATION_LOCK_TX);
      if (!done) continue;
      changed++;
      this.logger.log(
        `Producer ${candidate.id}: entityType set to ${entityType} from companyType "${candidate.companyType}"`,
      );
    }
    return changed;
  }

  /**
   * Transition for the owner decision of 2026-12-17 (a producer needs only
   * its national ID: a company its representative's, an individual its own).
   * A producer whose required ID was approved while it waited on documents
   * that are optional now meets the rule, but nothing re-checks it: no review
   * is left to run the bookkeeping, so its summary would sit at PENDING with
   * nothing to review. Grant those here by the same rule as an approval
   * (recomputeInTx, "DECISION": decideRecompute grants only when every
   * requirement has an approval that counts toward a grant), and send the
   * notice an approval that grants sends, after the commit.
   *
   * Candidates are read in SQL by countsTowardGrant's rule: not deleted, not
   * verified, and every requirement of the entityType has an APPROVED row
   * filed after the last cycle start (any, if never approved) and decided in
   * the last 90 days. A talent's own ID is left out, as in
   * expireStaleApprovals: its approval never ran the producer bookkeeping.
   * Each is re-checked under the user's lock (still unverified, then the
   * policy). Idempotent: a grant sets verified = true and moves verifiedAt
   * past every row, so a second run finds nothing. Bounded per pass;
   * returns how many producers were granted.
   */
  async grantCompletedSets(now: Date, limit: number): Promise<number> {
    const cutoff = new Date(
      now.getTime() - PRODUCER_VERIFICATION_SET_WINDOW_DAYS * MS_PER_DAY,
    );
    const talentKinds = Prisma.join([...VERIFICATION_TALENT_KINDS]);
    const counting = (kinds: readonly string[]) => Prisma.sql`EXISTS (
          SELECT 1 FROM "Verification" v
          WHERE v."userId" = p."userId"
            AND v."status" = 'APPROVED'
            AND v."kind"::text IN (${Prisma.join([...kinds])})
            AND COALESCE(v."reviewedAt", v."createdAt") >= ${cutoff}
            AND (p."verifiedAt" IS NULL OR v."createdAt" > p."verifiedAt")
            AND (v."kind"::text NOT IN (${talentKinds})
                 OR NOT EXISTS (SELECT 1 FROM "TalentProfile" t
                                WHERE t."userId" = p."userId"
                                  AND t."deletedAt" IS NULL)))`;
    const complete = Prisma.join(
      ProducerEntityTypeValues.map(
        (type) =>
          Prisma.sql`(p."entityType"::text = ${type} AND ${Prisma.join(
            PRODUCER_REQUIRED_KINDS[type].map(counting),
            " AND ",
          )})`,
      ),
      " OR ",
    );
    const users = await this.prisma.$queryRaw<{ userId: string }[]>`
      SELECT p."userId"
      FROM "ProducerProfile" p
      WHERE p."deletedAt" IS NULL
        AND p."verified" = false
        AND (${complete})
      ORDER BY p."userId"
      LIMIT ${limit}`;
    let granted = 0;
    for (const { userId } of users) {
      const caseRow = await this.prisma.$transaction(async (tx) => {
        await lockVerificationsOf(tx, userId);
        const profile = await tx.producerProfile.findFirst({
          where: { userId, deletedAt: null, verified: false },
          select: { id: true },
        });
        if (!profile) return null;
        const outcome = await this.recomputeInTx(tx, userId, "DECISION", now);
        if (outcome.action !== "GRANT") return null;
        // One requirement per entity type: the ID row is the case row.
        const row = await tx.verification.findUniqueOrThrow({
          where: { id: outcome.caseRowIds[0] },
          select: { id: true, kind: true },
        });
        this.logger.log(
          `Producer ${profile.id}: granted on an approval that already meets the rule of 2026-12-17`,
        );
        return row;
      }, VERIFICATION_LOCK_TX);
      if (!caseRow) continue;
      granted += 1;
      const payload: VerificationDecidedPayload = {
        verificationId: caseRow.id,
        recipientUserId: userId,
        kind: caseRow.kind,
        filedAs: "PRODUCER",
      };
      await emitSettled(this.events, Events.VerificationApproved, payload);
    }
    return granted;
  }

  /**
   * Close approvals that no longer count (staleApprovalSince): EXPIRED,
   * ending when they stopped counting (an end already on the row is kept).
   * Otherwise GET /v1/verifications/me shows APPROVED for a document the
   * summary lists as missing. A talent's own ID (a user with a talent
   * profile files NATIONAL_ID / PASSPORT as a talent) is left alone. One
   * producer at a time under the user's lock; idempotent, since only
   * APPROVED rows change. Bounded per pass; returns how many rows closed.
   */
  async expireStaleApprovals(now: Date, limit: number): Promise<number> {
    const cutoff = new Date(
      now.getTime() - PRODUCER_VERIFICATION_SET_WINDOW_DAYS * MS_PER_DAY,
    );
    // The same rule as staleApprovalSince, so a producer it picks always
    // has something to close and cannot crowd out the rest.
    const requiredKind = Prisma.join(
      ProducerEntityTypeValues.map(
        (type) =>
          Prisma.sql`(p."entityType"::text = ${type} AND v."kind"::text IN (${Prisma.join(
            PRODUCER_REQUIRED_KINDS[type].flat(),
          )}))`,
      ),
      " OR ",
    );
    const users = await this.prisma.$queryRaw<{ userId: string }[]>`
      SELECT DISTINCT p."userId"
      FROM "ProducerProfile" p
      JOIN "Verification" v ON v."userId" = p."userId"
      WHERE p."deletedAt" IS NULL
        AND v."status" = 'APPROVED'
        AND COALESCE(v."reviewedAt", v."createdAt") < ${cutoff}
        AND (${requiredKind})
        AND (v."kind"::text NOT IN (${Prisma.join([...VERIFICATION_TALENT_KINDS])})
             OR NOT EXISTS (SELECT 1 FROM "TalentProfile" t
                            WHERE t."userId" = p."userId"
                              AND t."deletedAt" IS NULL))
        AND ((p."verifiedAt" IS NULL AND p."verified" = false)
             OR v."createdAt" > p."verifiedAt"
             OR (p."verifiedAt" IS NOT NULL
                 AND p."verificationExpiresAt" IS NOT NULL
                 AND p."verificationExpiresAt" <= ${now}))
      ORDER BY p."userId"
      LIMIT ${limit}`;
    let closed = 0;
    for (const { userId } of users) {
      closed += await this.prisma.$transaction(async (tx) => {
        await lockVerificationsOf(tx, userId);
        const profile = await tx.producerProfile.findFirst({
          where: { userId, deletedAt: null },
        });
        if (!profile) return 0;
        const talent = await tx.talentProfile.findFirst({
          where: { userId, deletedAt: null },
          select: { id: true },
        });
        const rows = await tx.verification.findMany({
          where: { userId, status: "APPROVED" },
          select: { ...POLICY_ROW_SELECT, expiresAt: true },
        });
        let count = 0;
        for (const row of rows) {
          const kind = row.kind as VerificationKind;
          if (talent && isVerificationTalentKind(kind)) continue;
          const since = staleApprovalSince(row, profile, now);
          if (!since) continue;
          const written = await tx.verification.updateMany({
            where: { id: row.id, status: "APPROVED" },
            data: { status: "EXPIRED", expiresAt: row.expiresAt ?? since },
          });
          count += written.count;
        }
        if (count > 0) {
          this.logger.log(
            `Producer ${profile.id}: ${count} approval(s) no longer counting closed`,
          );
        }
        return count;
      }, VERIFICATION_LOCK_TX);
    }
    return closed;
  }

  /**
   * Take the badge off every producer whose approval has ended. Returns how
   * many lapsed in this pass; each one gets exactly one "expired" notice —
   * the guarded `verified: true → false` write is the dedup, so a second run
   * or a second instance finds nothing to do.
   */
  async sweepExpired(now: Date, limit: number): Promise<number> {
    const due = await this.prisma.producerProfile.findMany({
      where: {
        verified: true,
        deletedAt: null,
        verificationExpiresAt: { lte: now },
      },
      select: { id: true },
      orderBy: { verificationExpiresAt: "asc" },
      take: limit,
    });
    let expired = 0;
    for (const { id } of due) {
      const lapsed = await this.expireOne(id, now);
      if (!lapsed) continue;
      expired += 1;
      const payload: ProducerVerificationExpiryPayload = {
        producerId: lapsed.id,
        recipientUserId: lapsed.userId,
        expiresAt: lapsed.verificationExpiresAt!.toISOString(),
        daysLeft: 0,
      };
      await emitSettled(
        this.events,
        Events.ProducerVerificationExpired,
        payload,
      );
    }
    return expired;
  }

  /**
   * "Expires soon": 30 and 7 days before the end, once each per cycle. A
   * producer first seen inside the 7-day window gets only the 7-day reminder
   * (both stamps are set). Stamp first, then notify — the same order as the
   * schedule sweeps, so a crash between the two loses a reminder rather than
   * sending it twice.
   */
  async sweepReminders(now: Date, limit: number): Promise<number> {
    // The nearer step first: a 7-day reminder also settles the 30-day one.
    const steps = [...REMINDER_STEPS].sort((a, b) => a.days - b.days);
    let sent = 0;
    for (const step of steps) {
      sent += await this.remindStep(step, now, limit - sent);
      if (sent >= limit) break;
    }
    return sent;
  }

  private async remindStep(
    { days, stamp }: ReminderStep,
    now: Date,
    limit: number,
  ): Promise<number> {
    if (limit <= 0) return 0;
    const windowEnd = new Date(now.getTime() + days * MS_PER_DAY);
    const due = await this.prisma.producerProfile.findMany({
      where: {
        verified: true,
        deletedAt: null,
        verificationExpiresAt: { gt: now, lte: windowEnd },
        [stamp]: null,
      },
      select: { id: true, userId: true, verificationExpiresAt: true },
      orderBy: { verificationExpiresAt: "asc" },
      take: limit,
    });
    let sent = 0;
    for (const row of due) {
      // Guarded on the end date read above: a renewal committed since then
      // moved it (and reset the stamps), and this reminder is about the old
      // cycle — it must neither be sent nor stamp the new one.
      const sameCycle = {
        id: row.id,
        verified: true,
        verificationExpiresAt: row.verificationExpiresAt,
      };
      const { count } = await this.prisma.producerProfile.updateMany({
        where: { ...sameCycle, [stamp]: null },
        data: { [stamp]: now },
      });
      if (count === 0) continue;
      // The nearer reminder settles every further one still unsent.
      for (const further of REMINDER_STEPS.filter((s) => s.days > days)) {
        await this.prisma.producerProfile.updateMany({
          where: { ...sameCycle, [further.stamp]: null },
          data: { [further.stamp]: now },
        });
      }
      sent += 1;
      const payload: ProducerVerificationExpiryPayload = {
        producerId: row.id,
        recipientUserId: row.userId,
        expiresAt: row.verificationExpiresAt!.toISOString(),
        daysLeft: daysUntil(row.verificationExpiresAt!, now),
      };
      await emitSettled(
        this.events,
        Events.ProducerVerificationExpiring,
        payload,
      );
    }
    return sent;
  }

  /**
   * One producer's lapse, under the user's lock so it cannot interleave with
   * an approval renewing the same cycle. The cycle's APPROVED rows (filed up
   * to its start) become EXPIRED; rows filed after the start are renewal
   * documents and stay approved for the next grant.
   */
  private async expireOne(
    producerId: string,
    now: Date,
  ): Promise<ProducerProfile | null> {
    return this.prisma.$transaction(async (tx) => {
      const profile = await tx.producerProfile.findUniqueOrThrow({
        where: { id: producerId },
      });
      await lockVerificationsOf(tx, profile.userId);
      const { count } = await tx.producerProfile.updateMany({
        where: {
          id: producerId,
          verified: true,
          verificationExpiresAt: { lte: now },
        },
        data: { verified: false },
      });
      if (count === 0) return null;
      const lapsed = await tx.producerProfile.findUniqueOrThrow({
        where: { id: producerId },
      });
      const cycleRows: Prisma.VerificationWhereInput = {
        userId: lapsed.userId,
        status: "APPROVED",
        ...(lapsed.verifiedAt ? { createdAt: { lte: lapsed.verifiedAt } } : {}),
      };
      await tx.verification.updateMany({
        where: { ...cycleRows, expiresAt: null },
        data: { status: "EXPIRED", expiresAt: lapsed.verificationExpiresAt },
      });
      await tx.verification.updateMany({
        where: cycleRows,
        data: { status: "EXPIRED" },
      });
      this.logger.log(`Producer ${producerId}: approval expired`);
      return lapsed;
    }, VERIFICATION_LOCK_TX);
  }

  private async apply(
    tx: Prisma.TransactionClient,
    profile: ProducerProfile,
    outcome: RecomputeOutcome,
    now: Date,
  ): Promise<void> {
    switch (outcome.action) {
      case "GRANT": {
        const expiresAt = approvalEndFor(now);
        await tx.producerProfile.update({
          where: { id: profile.id },
          data: {
            verified: true,
            verifiedAt: now,
            verificationExpiresAt: expiresAt,
            verifiedEntityType: profile.entityType,
            verificationReminder30SentAt: null,
            verificationReminder7SentAt: null,
          },
        });
        await tx.verification.updateMany({
          where: { id: { in: [...outcome.caseRowIds] } },
          data: { expiresAt },
        });
        // Superseded: every other APPROVED row for these requirements (the
        // previous cycle's set, an approval that went stale, a second ID)
        // ends now, so the producer's list shows one approval per kind.
        // Optional kinds are not touched: a company's registry and tax card
        // and an individual's passport stay approved.
        await tx.verification.updateMany({
          where: {
            userId: profile.userId,
            status: "APPROVED",
            kind: { in: PRODUCER_REQUIRED_KINDS[profile.entityType].flat() },
            id: { notIn: [...outcome.caseRowIds] },
          },
          data: { status: "EXPIRED", expiresAt: now },
        });
        return;
      }
      case "RESTORE":
        await tx.producerProfile.update({
          where: { id: profile.id },
          data: { verified: true },
        });
        return;
      case "REVOKE":
        await tx.producerProfile.update({
          where: { id: profile.id },
          data: { verified: false },
        });
        return;
      case "NONE":
        return;
    }
  }

  private rowsOf(
    db: Prisma.TransactionClient,
    userId: string,
  ): Promise<PolicyRow[]> {
    return db.verification.findMany({
      where: { userId },
      select: POLICY_ROW_SELECT,
    });
  }
}

type ReminderStamp =
  | "verificationReminder30SentAt"
  | "verificationReminder7SentAt";

interface ReminderStep {
  readonly days: number;
  readonly stamp: ReminderStamp;
}

/** PRODUCER_VERIFICATION_REMINDER_DAYS, each with the column that dedups it. */
const REMINDER_STEPS: readonly ReminderStep[] = [
  {
    days: PRODUCER_VERIFICATION_REMINDER_DAYS[0],
    stamp: "verificationReminder30SentAt",
  },
  {
    days: PRODUCER_VERIFICATION_REMINDER_DAYS[1],
    stamp: "verificationReminder7SentAt",
  },
];
