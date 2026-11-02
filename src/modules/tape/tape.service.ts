import { Injectable, Logger } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";

import { TAPE_LIMIT_SEC_DEFAULT } from "@shared";
import type {
  CreateTapeRequestInput,
  DeclineTapeInput,
  ListTapeRequestsQuery,
  SubmitTapeInput,
  TapeRequestEventPayload,
  TapeRequestListResult,
  TapeRequestView,
} from "@shared";
import {
  Events,
  MEDIA_THUMB_KEY_SEGMENT,
  TAPE_KEY_SEGMENT,
  TAPE_RETENTION_DAYS,
  TAPE_STREAM_TTL_SECONDS,
} from "@shared";

import { ForbiddenError, NotFoundError } from "../../common/errors/app-error";
import { TapeTooLongError } from "../../common/errors/domain-errors";
import {
  MediaUploadMismatchError,
  MediaUploadMissingError,
  TapeRequestExistsError,
  TapeRequestInvalidTransitionError,
} from "../../common/errors/domain-errors";
import { isUniqueViolation } from "../../common/errors/prisma-errors";
import { decodeCursor, encodeCursor } from "../../common/pagination/cursor";
import { R2Service } from "../../infra/media/r2.service";
import {
  redactContactDetails,
  sanitizeMessageBody,
} from "../../common/anti-leakage/anti-leakage";
import { assertProjectOpen } from "../application/project-open";
import { ProducerRepository } from "../producer/producer.repository";
import { TalentRepository } from "../talent/talent.repository";

import { buildSlateSnapshot } from "./helpers/slate";
import {
  NO_TAPE_STREAM,
  toTapeRequestView,
  type TapeStreamUrls,
} from "./tape.mapper";
import {
  TapeRequestRepository,
  type TapeRequestWithEmbeds,
} from "./tape.repository";
import { emitSettled } from "../../common/events/emit-settled";

// =============================================================================
// TapeService — Sprint 11 self-tape (audition tape) requests.
// -----------------------------------------------------------------------------
// Rules:
//   - Producers request tapes only on applications to their OWN roles;
//     anything else 404s (ownership leak guard).
//   - Only live applications (SUBMITTED / SHORTLISTED) on a live call can
//     be asked for a tape (409 TapeRequestInvalidTransitionError /
//     RoleNotOpenError).
//   - One REQUESTED tape request at a time per application
//     (TapeRequestExistsError); cancelled/answered history is kept.
//   - The tape upload is a media presign with purpose TAPE — the key must
//     live under the talent's tape/ prefix, the poster thumbnail under
//     their thumb/ prefix (MediaUploadMismatchError otherwise). Tapes
//     never become MediaAsset rows.
//   - Decline reasons run through the same anti-leakage sanitizer as chat.
//   - REQUESTED is the only non-terminal status: submit / decline (talent)
//     and cancel (producer) all require it.
// =============================================================================

const TAPEABLE_APPLICATION_STATUSES: readonly string[] = [
  "SUBMITTED",
  "SHORTLISTED",
];

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// Rows per retention run. Bounded so one sweep cannot hold a connection
// open over an unbounded backlog; the next run picks up the remainder.
export const TAPE_RETENTION_BATCH_LIMIT = 200;
export const TAPE_RETENTION_CRON = "0 4 * * *";

const TAPE_DURATION_TOLERANCE_SEC = 1;

/**
 * `key` sits directly under `prefix` as one flat segment. `startsWith` alone
 * accepted `talent/t1/tape/../../t2/tape/x.mp4`.
 */
function isFlatKeyUnder(key: string, prefix: string): boolean {
  if (!key.startsWith(prefix)) return false;
  const rest = key.slice(prefix.length);
  return rest.length > 0 && !rest.includes("/") && !rest.startsWith(".");
}

@Injectable()
export class TapeService {
  private readonly logger = new Logger(TapeService.name);

  constructor(
    private readonly repo: TapeRequestRepository,
    private readonly producers: ProducerRepository,
    private readonly talents: TalentRepository,
    private readonly r2: R2Service,
    private readonly events: EventEmitter2,
  ) {}

  // ---------------------------------------------------------------------
  // Streaming URLs (ON-SET Phase 5).
  //
  // Tapes are private. A streaming URL is minted per response, expires
  // after TAPE_STREAM_TTL_SECONDS, and is handed ONLY to the two parties
  // to the request: the talent who taped and the producer who asked.
  //
  // Every call site must pass `canStream` explicitly. That is deliberate
  // friction — a new read path should have to state its entitlement rather
  // than inherit streaming access by forgetting a parameter.
  // ---------------------------------------------------------------------
  private async resolveStreamUrls(
    request: Pick<TapeRequestWithEmbeds, "videoKey" | "thumbKey">,
    canStream: boolean,
  ): Promise<TapeStreamUrls> {
    if (!canStream) return NO_TAPE_STREAM;
    const [videoUrl, thumbUrl] = await Promise.all([
      this.sign(request.videoKey),
      this.sign(request.thumbKey),
    ]);
    return { videoUrl, thumbUrl };
  }

  /**
   * A key becomes a URL only here, only for an entitled reader, and only
   * for TAPE_STREAM_TTL_SECONDS. No key means no tape — either it was never
   * submitted or the retention sweep took the bytes.
   */
  private async sign(key: string | null): Promise<string | null> {
    if (!key) return null;
    return this.r2.createPresignedGet({
      key,
      ttlSeconds: TAPE_STREAM_TTL_SECONDS,
    });
  }

  /** Batch-resolve a page. Signing is a local HMAC, so this is cheap. */
  private mapWithStreams(
    rows: TapeRequestWithEmbeds[],
    canStream: boolean,
  ): Promise<TapeRequestView[]> {
    return Promise.all(
      rows.map(async (row) =>
        toTapeRequestView(row, await this.resolveStreamUrls(row, canStream)),
      ),
    );
  }

  async create(
    userId: string,
    applicationId: string,
    input: CreateTapeRequestInput,
  ): Promise<TapeRequestView> {
    const producer = await this.producers.findByUserId(userId);
    if (!producer) throw new ForbiddenError("Producer profile required");

    const application = await this.repo.findApplicationForTape(applicationId);
    if (!application || application.role.project.producerId !== producer.id) {
      throw new NotFoundError("Application not found");
    }
    // QA 2026-11-02: no new asks on a closed or unpublished call.
    assertProjectOpen(application.role.project);
    if (!TAPEABLE_APPLICATION_STATUSES.includes(application.status)) {
      // A state conflict, so 409 (QA 2026-11-02 P3), not 403.
      throw new TapeRequestInvalidTransitionError(
        "Self-tapes can only be requested on submitted or shortlisted applications.",
        undefined,
        { applicationStatus: application.status },
      );
    }

    const open = await this.repo.findRequestedByApplication(applicationId);
    if (open) {
      throw this.requestExists();
    }

    let created: TapeRequestWithEmbeds;
    try {
      created = await this.repo.create({
        applicationId,
        talentId: application.talentId,
        producerId: producer.id,
        instructions: redactContactDetails(input.instructions),
        sides: redactContactDetails(input.sides) ?? null,
        dueAt: input.dueAt ? new Date(input.dueAt) : null,
        // NULL means "service default"; the view resolves it on the way out.
        tapeLimitSec: input.tapeLimitSec ?? null,
      });
    } catch (err) {
      // Parallel creates all pass the check above; the partial unique index
      // (applicationId) WHERE status = 'REQUESTED' lets exactly one in.
      if (isUniqueViolation(err)) throw this.requestExists();
      throw err;
    }

    await emitSettled(
      this.events,
      Events.TapeRequestCreated,
      this.eventPayload(created, application.talent.userId),
    );

    // Nothing has been taped yet — there is no media to stream.
    return toTapeRequestView(created, NO_TAPE_STREAM);
  }

  async listMine(
    userId: string,
    query: ListTapeRequestsQuery,
  ): Promise<TapeRequestListResult> {
    const talent = await this.talents.findByUserId(userId);
    if (!talent) throw new ForbiddenError("Talent profile required");
    const cursorId = decodeCursor(query.cursor)?.id;
    const rows = await this.repo.listRequestedForTalent({
      talentId: talent.id,
      cursorId,
      limit: query.limit,
      ...(query.status ? { status: query.status } : {}),
    });
    const hasMore = rows.length > query.limit;
    // Every row belongs to the calling talent — they may stream their own.
    const items = await this.mapWithStreams(
      hasMore ? rows.slice(0, query.limit) : rows,
      true,
    );
    const nextCursor =
      hasMore && items.length > 0
        ? encodeCursor({ id: items[items.length - 1].id })
        : null;
    return { items, nextCursor };
  }

  /** Participants only — everyone else 404s so application ids don't leak. */
  async listForApplication(
    userId: string,
    applicationId: string,
  ): Promise<TapeRequestView[]> {
    const application =
      await this.repo.findApplicationParticipants(applicationId);
    const isParticipant =
      application &&
      (application.talent.userId === userId ||
        application.role.project.producer.userId === userId);
    if (!isParticipant) throw new NotFoundError("Application not found");
    const rows = await this.repo.listByApplication(applicationId);
    // Participation was just proven above: this caller is either the talent
    // who taped or the producer who asked, and no one else reaches here.
    return this.mapWithStreams(rows, true);
  }

  async submit(
    userId: string,
    tapeRequestId: string,
    input: SubmitTapeInput,
  ): Promise<TapeRequestView> {
    const { request, talentId } = await this.expectOwnedByTalent(
      userId,
      tapeRequestId,
    );
    this.expectRequested(request);

    if (
      !isFlatKeyUnder(input.tapeKey, `talent/${talentId}/${TAPE_KEY_SEGMENT}/`)
    ) {
      throw new MediaUploadMismatchError(
        "Upload key mismatch",
        "Tape key does not belong to this talent.",
      );
    }
    if (
      input.thumbKey &&
      !isFlatKeyUnder(
        input.thumbKey,
        `talent/${talentId}/${MEDIA_THUMB_KEY_SEGMENT}/`,
      )
    ) {
      throw new MediaUploadMismatchError(
        "Upload key mismatch",
        "Thumbnail key does not belong to this talent.",
      );
    }

    // Q1.6 (QA F-16): the limit is the producer's contract. One second of
    // slack absorbs container rounding on the client.
    const limitSec = request.tapeLimitSec ?? TAPE_LIMIT_SEC_DEFAULT;
    if (input.durationMs > (limitSec + TAPE_DURATION_TOLERANCE_SEC) * 1000) {
      throw new TapeTooLongError(
        "Tape too long",
        `This request allows ${limitSec} seconds; the tape runs ${Math.round(input.durationMs / 1000)}.`,
        { tapeLimitSec: limitSec, durationMs: input.durationMs },
      );
    }

    // QA 2026-11-02: the bytes must actually be there. A ghost key flipped
    // hasTape (a ranking boost) and left the producer a dead player.
    await this.assertUploaded(input.tapeKey);
    if (input.thumbKey) await this.assertUploaded(input.thumbKey);

    // Freeze the slate as of RIGHT NOW. It is a record of who this talent
    // was on the day they taped — later profile edits must not rewrite a
    // card a producer has already watched.
    const now = new Date();
    const [slateTalent, creditsCount] = await Promise.all([
      this.repo.findTalentForSlate(talentId),
      this.repo.countCompletedBookings(talentId),
    ]);

    const updated = await this.answerRequested(tapeRequestId, {
      status: "SUBMITTED",
      submittedAt: now,
      // Keys, not URLs. The read path signs these per response; a stored
      // durable URL would be a permanent unauthenticated copy of someone's
      // audition, which is exactly what Phase 5 removed.
      videoKey: input.tapeKey,
      thumbKey: input.thumbKey ?? null,
      durationMs: input.durationMs,
      slateSnapshot: slateTalent
        ? buildSlateSnapshot(slateTalent, creditsCount, now)
        : undefined,
      // ON-SET Phase 6: denormalised onto the application because it is a
      // sort key on the producer's trust-first applicant list. Set here
      // rather than derived on read — this is the moment bytes arrived, and
      // it is never unset: a submitted tape stays submitted even if the
      // request is later cancelled.
      application: { update: { hasTape: true } },
    });

    await emitSettled(
      this.events,
      Events.TapeRequestSubmitted,
      this.eventPayload(updated, updated.producer.userId),
    );

    // The submitting talent owns this tape.
    return toTapeRequestView(
      updated,
      await this.resolveStreamUrls(updated, true),
    );
  }

  private async assertUploaded(key: string): Promise<void> {
    const head = await this.r2.headObject(key);
    if (!head.exists) {
      throw new MediaUploadMissingError(
        "Upload not found",
        "Upload the file to the presigned URL before submitting the tape.",
      );
    }
  }

  /**
   * First producer playback. Write-once: a rewatch must not move the
   * timestamp, because the talent's Sent tab reads it as "when they saw
   * it", not "when they last saw it".
   *
   * 404 (not 403) for anyone who is not the owning producer, so tape ids
   * do not leak by probing.
   */
  async markWatched(userId: string, tapeRequestId: string): Promise<void> {
    const producer = await this.producers.findByUserId(userId);
    if (!producer) throw new ForbiddenError("Producer profile required");
    const request = await this.repo.findById(tapeRequestId);
    if (!request || request.producerId !== producer.id) {
      throw new NotFoundError("Tape request not found");
    }
    // Idempotent, and never on an unsubmitted request.
    if (request.status !== "SUBMITTED" || request.watchedAt !== null) return;

    await this.repo.update(tapeRequestId, { watchedAt: new Date() });
  }

  async decline(
    userId: string,
    tapeRequestId: string,
    input: DeclineTapeInput,
  ): Promise<TapeRequestView> {
    const { request } = await this.expectOwnedByTalent(userId, tapeRequestId);
    this.expectRequested(request);

    // Same anti-leakage policy as chat/ratings: strip phones/emails/URLs.
    const sanitized =
      input.reason !== undefined ? sanitizeMessageBody(input.reason) : null;

    const updated = await this.answerRequested(tapeRequestId, {
      status: "DECLINED",
      declinedAt: new Date(),
      declineReason: sanitized?.body ?? null,
    });

    await emitSettled(
      this.events,
      Events.TapeRequestDeclined,
      this.eventPayload(updated, updated.producer.userId, sanitized?.body),
    );

    // Terminal without media — a declined or cancelled request has no tape.
    return toTapeRequestView(updated, NO_TAPE_STREAM);
  }

  async cancel(
    userId: string,
    tapeRequestId: string,
  ): Promise<TapeRequestView> {
    const producer = await this.producers.findByUserId(userId);
    if (!producer) throw new ForbiddenError("Producer profile required");
    const request = await this.repo.findById(tapeRequestId);
    if (!request || request.producerId !== producer.id) {
      throw new NotFoundError("Tape request not found");
    }
    this.expectRequested(request);

    const updated = await this.answerRequested(tapeRequestId, {
      status: "CANCELLED",
      cancelledAt: new Date(),
    });

    await emitSettled(
      this.events,
      Events.TapeRequestCancelled,
      this.eventPayload(updated, updated.talent.userId),
    );

    // Terminal without media — a declined or cancelled request has no tape.
    return toTapeRequestView(updated, NO_TAPE_STREAM);
  }

  /**
   * Retention sweep (ON-SET Phase 5). Deletes the media of tapes submitted
   * more than TAPE_RETENTION_DAYS ago and stamps `expiredAt`. The request
   * row survives — history stays readable, only the bytes go.
   *
   * Per-row isolation: one object that refuses to delete must not stall the
   * sweep for every row behind it.
   *
   * A row is marked expired ONLY when its objects actually went away. It is
   * tempting to stamp `expiredAt` regardless — it keeps the sweep tidy and
   * the row stops being readable either way — but that would record a
   * deletion that did not happen and leave the bytes in storage with
   * nothing left pointing at them to retry. The retention promise is about
   * the bytes, not the flag. A failed row simply reappears in the next
   * run; object deletes are idempotent, so a key that is already gone
   * succeeds rather than looping forever.
   */
  async sweepExpiredTapes(
    batchLimit: number,
    now: Date = new Date(),
  ): Promise<{ expired: number; deleteFailures: number }> {
    const cutoff = new Date(now.getTime() - TAPE_RETENTION_DAYS * MS_PER_DAY);
    const rows = await this.repo.listExpirable(cutoff, batchLimit);

    let expired = 0;
    let deleteFailures = 0;

    for (const row of rows) {
      let allDeleted = true;
      for (const key of [row.videoKey, row.thumbKey]) {
        if (!key) continue;
        try {
          await this.r2.deleteObject(key);
        } catch (err) {
          allDeleted = false;
          deleteFailures += 1;
          this.logger.warn(
            `Retention: failed to delete ${key} for tape ${row.id}: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }

      if (!allDeleted) {
        // Leave the row untouched so the next run retries. Recording an
        // expiry we did not carry out would strand the bytes permanently.
        continue;
      }

      try {
        await this.repo.markExpired(row.id, now);
        expired += 1;
      } catch (err) {
        this.logger.error(
          `Retention: failed to mark tape ${row.id} expired`,
          err as Error,
        );
      }
    }

    return { expired, deleteFailures };
  }

  /** 404 (not 403) on non-owners so tape-request ids don't leak. */
  private requestExists(): TapeRequestExistsError {
    return new TapeRequestExistsError(
      "A self-tape request is already open for this application.",
    );
  }

  private async expectOwnedByTalent(
    userId: string,
    tapeRequestId: string,
  ): Promise<{ request: TapeRequestWithEmbeds; talentId: string }> {
    const talent = await this.talents.findByUserId(userId);
    if (!talent) throw new ForbiddenError("Talent profile required");
    const request = await this.repo.findById(tapeRequestId);
    if (!request || request.talentId !== talent.id) {
      throw new NotFoundError("Tape request not found");
    }
    return { request, talentId: talent.id };
  }

  /**
   * The guarded write behind submit/decline/cancel. expectRequested is the
   * friendly read; this is what holds when two answers race (one wins, the
   * rest get the same 409 a late answer gets).
   */
  private async answerRequested(
    tapeRequestId: string,
    data: Parameters<TapeRequestRepository["updateIfRequested"]>[1],
  ): Promise<TapeRequestWithEmbeds> {
    const updated = await this.repo.updateIfRequested(tapeRequestId, data);
    if (!updated) {
      throw new TapeRequestInvalidTransitionError(
        "This self-tape request has already been answered or cancelled.",
      );
    }
    return updated;
  }

  private expectRequested(request: TapeRequestWithEmbeds): void {
    if (request.status !== "REQUESTED") {
      throw new TapeRequestInvalidTransitionError(
        "This self-tape request has already been answered or cancelled.",
      );
    }
  }

  private eventPayload(
    request: TapeRequestWithEmbeds,
    recipientUserId: string,
    reason?: string,
  ): TapeRequestEventPayload {
    return {
      tapeRequestId: request.id,
      applicationId: request.applicationId,
      roleId: request.application.role.id,
      talentId: request.talentId,
      producerId: request.producerId,
      recipientUserId,
      roleTitle: request.application.role.title,
      projectTitle: request.application.role.project.title,
      producerCompanyName: request.producer.companyName,
      talentDisplayName: request.talent.displayName,
      ...(reason ? { reason } : {}),
    };
  }
}
