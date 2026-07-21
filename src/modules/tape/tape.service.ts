import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';

import type {
  CreateTapeRequestInput,
  DeclineTapeInput,
  ListTapeRequestsQuery,
  SubmitTapeInput,
  TapeRequestEventPayload,
  TapeRequestListResult,
  TapeRequestView,
} from '@shared';
import { Events, MEDIA_THUMB_KEY_SEGMENT, TAPE_KEY_SEGMENT } from '@shared';

import { ForbiddenError, NotFoundError } from '../../common/errors/app-error';
import {
  MediaUploadMismatchError,
  TapeRequestExistsError,
  TapeRequestInvalidTransitionError,
  TapeRequestNotAllowedError,
} from '../../common/errors/domain-errors';
import { decodeCursor, encodeCursor } from '../../common/pagination/cursor';
import { R2Service } from '../../infra/media/r2.service';
import { sanitizeMessageBody } from '../messaging/anti-leakage';
import { ProducerRepository } from '../producer/producer.repository';
import { TalentRepository } from '../talent/talent.repository';

import { toTapeRequestView } from './tape.mapper';
import {
  TapeRequestRepository,
  type TapeRequestWithEmbeds,
} from './tape.repository';

// =============================================================================
// TapeService — Sprint 11 self-tape (audition tape) requests.
// -----------------------------------------------------------------------------
// Rules:
//   - Producers request tapes only on applications to their OWN roles;
//     anything else 404s (ownership leak guard).
//   - Only live applications (SUBMITTED / SHORTLISTED) can be asked for
//     a tape (TapeRequestNotAllowedError — recoverable).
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
  'SUBMITTED',
  'SHORTLISTED',
];

@Injectable()
export class TapeService {
  constructor(
    private readonly repo: TapeRequestRepository,
    private readonly producers: ProducerRepository,
    private readonly talents: TalentRepository,
    private readonly r2: R2Service,
    private readonly events: EventEmitter2,
  ) {}

  async create(
    userId: string,
    applicationId: string,
    input: CreateTapeRequestInput,
  ): Promise<TapeRequestView> {
    const producer = await this.producers.findByUserId(userId);
    if (!producer) throw new ForbiddenError('Producer profile required');

    const application = await this.repo.findApplicationForTape(applicationId);
    if (!application || application.role.project.producerId !== producer.id) {
      throw new NotFoundError('Application not found');
    }
    if (!TAPEABLE_APPLICATION_STATUSES.includes(application.status)) {
      throw new TapeRequestNotAllowedError(
        'Self-tapes can only be requested on submitted or shortlisted applications.',
      );
    }

    const open = await this.repo.findRequestedByApplication(applicationId);
    if (open) {
      throw new TapeRequestExistsError(
        'A self-tape request is already open for this application.',
      );
    }

    const created = await this.repo.create({
      applicationId,
      talentId: application.talentId,
      producerId: producer.id,
      instructions: input.instructions,
      sides: input.sides ?? null,
      dueAt: input.dueAt ? new Date(input.dueAt) : null,
    });

    this.events.emit(
      Events.TapeRequestCreated,
      this.eventPayload(created, application.talent.userId),
    );

    return toTapeRequestView(created);
  }

  async listMine(
    userId: string,
    query: ListTapeRequestsQuery,
  ): Promise<TapeRequestListResult> {
    const talent = await this.talents.findByUserId(userId);
    if (!talent) throw new ForbiddenError('Talent profile required');
    const cursorId = decodeCursor(query.cursor)?.id;
    const rows = await this.repo.listRequestedForTalent({
      talentId: talent.id,
      cursorId,
      limit: query.limit,
    });
    const hasMore = rows.length > query.limit;
    const items = (hasMore ? rows.slice(0, query.limit) : rows).map(
      toTapeRequestView,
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
    if (!isParticipant) throw new NotFoundError('Application not found');
    const rows = await this.repo.listByApplication(applicationId);
    return rows.map(toTapeRequestView);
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

    if (!input.tapeKey.startsWith(`talent/${talentId}/${TAPE_KEY_SEGMENT}/`)) {
      throw new MediaUploadMismatchError(
        'Upload key mismatch',
        'Tape key does not belong to this talent.',
      );
    }
    if (
      input.thumbKey &&
      !input.thumbKey.startsWith(
        `talent/${talentId}/${MEDIA_THUMB_KEY_SEGMENT}/`,
      )
    ) {
      throw new MediaUploadMismatchError(
        'Upload key mismatch',
        'Thumbnail key does not belong to this talent.',
      );
    }

    const updated = await this.repo.update(tapeRequestId, {
      status: 'SUBMITTED',
      submittedAt: new Date(),
      videoUrl: this.r2.publicUrlFor(input.tapeKey),
      thumbUrl: input.thumbKey ? this.r2.publicUrlFor(input.thumbKey) : null,
      durationMs: input.durationMs ?? null,
    });

    this.events.emit(
      Events.TapeRequestSubmitted,
      this.eventPayload(updated, updated.producer.userId),
    );

    return toTapeRequestView(updated);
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

    const updated = await this.repo.update(tapeRequestId, {
      status: 'DECLINED',
      declinedAt: new Date(),
      declineReason: sanitized?.body ?? null,
    });

    this.events.emit(
      Events.TapeRequestDeclined,
      this.eventPayload(updated, updated.producer.userId, sanitized?.body),
    );

    return toTapeRequestView(updated);
  }

  async cancel(userId: string, tapeRequestId: string): Promise<TapeRequestView> {
    const producer = await this.producers.findByUserId(userId);
    if (!producer) throw new ForbiddenError('Producer profile required');
    const request = await this.repo.findById(tapeRequestId);
    if (!request || request.producerId !== producer.id) {
      throw new NotFoundError('Tape request not found');
    }
    this.expectRequested(request);

    const updated = await this.repo.update(tapeRequestId, {
      status: 'CANCELLED',
      cancelledAt: new Date(),
    });

    this.events.emit(
      Events.TapeRequestCancelled,
      this.eventPayload(updated, updated.talent.userId),
    );

    return toTapeRequestView(updated);
  }

  /** 404 (not 403) on non-owners so tape-request ids don't leak. */
  private async expectOwnedByTalent(
    userId: string,
    tapeRequestId: string,
  ): Promise<{ request: TapeRequestWithEmbeds; talentId: string }> {
    const talent = await this.talents.findByUserId(userId);
    if (!talent) throw new ForbiddenError('Talent profile required');
    const request = await this.repo.findById(tapeRequestId);
    if (!request || request.talentId !== talent.id) {
      throw new NotFoundError('Tape request not found');
    }
    return { request, talentId: talent.id };
  }

  private expectRequested(request: TapeRequestWithEmbeds): void {
    if (request.status !== 'REQUESTED') {
      throw new TapeRequestInvalidTransitionError(
        'This self-tape request has already been answered or cancelled.',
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
