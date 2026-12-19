import { Injectable, Logger } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";

import {
  BLOCKED_PRODUCERS_MAX,
  Events,
  type BlockPreviewResult,
  type BlockProducerInput,
  type BlockProducerResult,
  type TalentBlockedProducerPayload,
  type TalentUnavailablePayload,
} from "@shared";

import { NotFoundError } from "../../../common/errors/app-error";
import {
  isTransactionConflict,
  isUniqueViolation,
} from "../../../common/errors/prisma-errors";
import { emitSettled } from "../../../common/events/emit-settled";
import { TalentRepository } from "../talent.repository";

import {
  TalentBlockRepository,
  type BlockArgs,
  type BlockOutcome,
} from "./talent-block.repository";

// =============================================================================
// TalentBlockService — a talent blocks or unblocks a producer (round 4 set 3,
// decision 7; SET3-CONTRACT Part 4).
// -----------------------------------------------------------------------------
// block: one transaction (TalentBlockRepository) — block list, block row with
// the reason and note, the cascade, the optional report. After commit:
//   talent.blocked_producer → messaging drops the pair's thread counts and
//                             badges (and closes any thread opened since)
//   talent.unavailable      → one neutral PRODUCER_BOOKING_CANCELLED per
//                             booking the cascade cancelled, and one neutral
//                             TALENT_UNAVAILABLE per other project it changed;
//                             none when nothing changed
// Both are emitted on every block, first or repeat, because the cascade runs
// every time. The producer never learns of the block or its reason.
//
// unblock: list entry and row go together, and nothing else changes (round 4
// simplification 02, replacing QA 2026-11-02 N-3's reopen): closed threads
// stay closed, cancelled bookings stay cancelled, withdrawn and declined
// items stay as they are. Bookings the block left alone (shoot ended) take
// actions again, since they are only closed while the block lasts.
// =============================================================================

@Injectable()
export class TalentBlockService {
  private readonly logger = new Logger(TalentBlockService.name);

  constructor(
    private readonly talents: TalentRepository,
    private readonly blocks: TalentBlockRepository,
    private readonly events: EventEmitter2,
  ) {}

  async block(
    userId: string,
    input: BlockProducerInput,
  ): Promise<BlockProducerResult> {
    const talent = await this.talents.findByUserId(userId);
    if (!talent) throw new NotFoundError("Talent profile not found");
    const outcome = await this.blockOnce({
      talentId: talent.id,
      talentUserId: userId,
      producerId: input.producerId,
      reason: input.reason,
      note: input.note,
      alsoReport: input.alsoReport,
      max: BLOCKED_PRODUCERS_MAX,
    });
    await this.announce(talent, input.producerId, outcome);
    const { cascade } = outcome;
    return {
      withdrawnApplications: cascade.withdrawnApplications,
      declinedBookings: cascade.declinedBookings,
      cancelledBookings: cascade.cancelledBookings.length,
      declinedInvitations: cascade.declinedInvitations,
      closedThreads: cascade.closedThreads,
      reportId: outcome.reportId,
    };
  }

  /**
   * Round 4 simplification 02: what a block on `producerId` would cancel if
   * it ran now (the cascade's own filter). An unknown producer id is simply
   * an empty list, so the preview tells nobody which producers exist.
   */
  async preview(
    userId: string,
    producerId: string,
  ): Promise<BlockPreviewResult> {
    const talent = await this.talents.findByUserId(userId);
    if (!talent) throw new NotFoundError("Talent profile not found");
    const rows = await this.blocks.bookingsABlockCancels(
      talent.id,
      producerId,
      new Date(),
    );
    return {
      producerId,
      cancelsBookings: rows.map((b) => ({
        bookingId: b.id,
        projectTitle: b.role.project.title,
        roleTitle: b.role.title,
        shootStart: b.role.project.shootStart?.toISOString() ?? null,
        shootEnd: b.role.project.shootEnd?.toISOString() ?? null,
      })),
    };
  }

  async unblock(userId: string, producerId: string): Promise<void> {
    const talent = await this.talents.findByUserId(userId);
    if (!talent) throw new NotFoundError("Talent profile not found");
    await this.blocks.unblock(talent.id, producerId);
  }

  /**
   * Runs the block transaction once more, and only once, when it rolled back
   * whole for a reason a second run clears:
   *   - Postgres aborted it as a deadlock victim or for a serialization
   *     failure (a producer acting on the same rows at the same instant);
   *   - with alsoReport, the report's partial unique index refused the
   *     insert because the talent's own POST /v1/reports for this producer
   *     committed at the same instant — the second run matches that report.
   */
  private async blockOnce(args: BlockArgs): Promise<BlockOutcome> {
    try {
      return await this.blocks.block(args);
    } catch (err) {
      const raced = args.alsoReport && isUniqueViolation(err);
      if (!raced && !isTransactionConflict(err)) throw err;
      this.logger.warn(
        `Block by talent ${args.talentId} ${raced ? "raced a report" : "hit a transaction conflict"}; retrying once`,
      );
      return this.blocks.block(args);
    }
  }

  private async announce(
    talent: { id: string; displayName: string },
    producerId: string,
    { cascade, producerUserId }: BlockOutcome,
  ): Promise<void> {
    const blocked: TalentBlockedProducerPayload = {
      talentId: talent.id,
      producerId,
      closedThreads: cascade.closedThreads,
    };
    await emitSettled(this.events, Events.TalentBlockedProducer, blocked);
    // One notice per project, never two: where a booking was cancelled, its
    // PRODUCER_BOOKING_CANCELLED already tells the producer the talent is out
    // of that project, so TALENT_UNAVAILABLE would only repeat it.
    const cancelledIn = new Set(
      cascade.cancelledBookings.map((b) => b.projectId),
    );
    const projects = cascade.affectedProjects.filter(
      (p) => !cancelledIn.has(p.projectId),
    );
    if (projects.length === 0 && cascade.cancelledBookings.length === 0) {
      return;
    }
    const unavailable: TalentUnavailablePayload = {
      recipientUserId: producerUserId,
      producerId,
      talentId: talent.id,
      talentDisplayName: talent.displayName,
      projects: projects.map((p) => ({
        projectId: p.projectId,
        projectTitle: p.projectTitle,
      })),
      cancelledBookings: cascade.cancelledBookings.map((b) => ({
        bookingId: b.bookingId,
        applicationId: b.applicationId,
        roleTitle: b.roleTitle,
        projectId: b.projectId,
        projectTitle: b.projectTitle,
      })),
    };
    await emitSettled(this.events, Events.TalentUnavailable, unavailable);
  }
}
