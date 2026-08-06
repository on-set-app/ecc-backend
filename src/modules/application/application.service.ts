import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { ApplicationStatus, MediaAsset } from '@prisma/client';

import {
  Events,
  type ApplicationListResult,
  type ApplicationStatusChangedPayload,
  type ApplicationSubmittedPayload,
  type ApplicationView,
  type CreateApplicationInput,
  type ListProjectApplicationsQuery,
} from '@shared';

import { ForbiddenError, NotFoundError } from '../../common/errors/app-error';
import {
  ApplicationExistsError,
  ApplicationNotAllowedError,
} from '../../common/errors/domain-errors';
import { decodeCursor, encodeCursor } from '../../common/pagination/cursor';
import { ProducerRepository } from '../producer/producer.repository';
import { TalentRepository } from '../talent/talent.repository';

import {
  toApplicationView,
  type ApplicationWithEmbeds,
} from './application.mapper';
import { ApplicationRepository } from './application.repository';

// =============================================================================
// ApplicationService — aggregate root for the application's state machine.
// -----------------------------------------------------------------------------
// Every state transition (apply / shortlist / reject / withdraw) flows
// through this service. Each transition:
//   1. Loads the application + role + project + talent (one query)
//   2. Asserts the actor is allowed (talent owns own; producer owns project)
//   3. Asserts the source status allows the transition
//   4. Writes + returns the projected view
//
// The state machine (ApplicationStatus enum):
//
//                  apply
//   (none) ──────────────────► SUBMITTED
//                                  │
//             ┌────── shortlist ──┤
//             ▼                   ├── reject ──► REJECTED  (terminal)
//        SHORTLISTED               │
//             │                   └── withdraw (talent) ──► WITHDRAWN  (terminal)
//             ├── reject ────► REJECTED
//             ├── withdraw ──► WITHDRAWN
//             └── (book; Sprint 5) ──► BOOKED
//
// Re-applying after WITHDRAWN/REJECTED is blocked by the @@unique([roleId,
// talentId]) DB constraint — talent must wait for the producer to delete or
// for a future "re-open" affordance. This is intentional UX (single-pair).
// =============================================================================

const FOLDER_TO_STATUSES: Record<
  NonNullable<ListProjectApplicationsQuery['folder']>,
  readonly ApplicationStatus[]
> = {
  to_review: ['SUBMITTED'],
  shortlist: ['SHORTLISTED'],
  booked: ['BOOKED'],
  // "No" surfaces both producer-rejected and talent-withdrawn so the
  // producer's view is complete (withdrawn applications don't disappear,
  // they move to the No folder marked WITHDRAWN).
  no: ['REJECTED', 'WITHDRAWN'],
};

@Injectable()
export class ApplicationService {
  constructor(
    private readonly repo: ApplicationRepository,
    private readonly talents: TalentRepository,
    private readonly producers: ProducerRepository,
    private readonly events: EventEmitter2,
  ) {}

  // ===========================================================================
  // Talent surface
  // ===========================================================================

  /**
   * Talent applies to a role. Invariants (in actionable order):
   *   1. Talent has a profile + profile is not HIDDEN
   *   2. Selected media (if any) belong to this talent
   *   3. Role exists and parent project is PUBLISHED + role not closed
   *   4. No existing application for this (role, talent) pair
   * Throws ApplicationNotAllowedError (403) for 1+3 (recoverable on talent
   * side) and ApplicationExistsError (409) for 4.
   */
  async apply(
    userId: string,
    roleId: string,
    input: CreateApplicationInput,
  ): Promise<ApplicationView> {
    // 1. Load talent profile (with media for the ownership check)
    const talent = await this.talents.findByUserId(userId);
    if (!talent) {
      throw new ForbiddenError('Talent profile required to apply');
    }
    const talentWithMedia = talent as typeof talent & {
      mediaAssets?: MediaAsset[];
    };
    if (talentWithMedia.visibility === 'HIDDEN') {
      throw new ApplicationNotAllowedError(
        'Publish your profile before applying',
      );
    }

    // 2. Verify selected media ownership — talent can only attach assets
    // they own. We check against the populated mediaAssets[] from the same
    // findByUserId query (no extra round trip).
    const ownedMediaIds = new Set(
      (talentWithMedia.mediaAssets ?? [])
        .filter((m) => m.deletedAt === null)
        .map((m) => m.id),
    );
    for (const mediaId of input.selectedMediaIds) {
      if (!ownedMediaIds.has(mediaId)) {
        throw new ApplicationNotAllowedError(
          `Selected media ${mediaId} not owned by this talent`,
        );
      }
    }

    // 3. Load role + project for the open-role check. We hit the
    // application repo's prisma instance via a fresh findById — but we
    // don't have an application yet. Use a quick existence check on the
    // role itself.
    const existingPair = await this.repo.findByRoleAndTalent(roleId, talent.id);
    if (existingPair) {
      throw new ApplicationExistsError(
        'You have already applied to this role',
      );
    }

    // 4. Project state check via a side query. Cheap because we already
    // need the role for the Prisma create's `connect` call.
    const role = await this.findOpenRole(roleId);

    const created = await this.repo.create({
      role: { connect: { id: role.id } },
      talent: { connect: { id: talent.id } },
      note: input.note ?? null,
      selectedMediaIds: input.selectedMediaIds,
    });

    // Sprint 10: lets the invitation listener flip a PENDING invite for
    // this (role, talent) pair to ACCEPTED without coupling the modules.
    const submittedPayload: ApplicationSubmittedPayload = {
      applicationId: created.id,
      roleId: created.roleId,
      talentId: created.talentId,
      producerId: created.role.project.producerId,
    };
    this.events.emit(Events.ApplicationSubmitted, submittedPayload);

    return toApplicationView(created, 'talent');
  }

  /** Talent: list own applications, newest first, with role embed. */
  async listForTalent(
    userId: string,
    cursor: string | undefined,
    limit: number,
  ): Promise<ApplicationListResult> {
    const talent = await this.talents.findByUserId(userId);
    if (!talent) {
      throw new ForbiddenError('Talent profile required');
    }
    const cursorId = decodeCursor(cursor)?.id;
    const rows = await this.repo.listForTalent(talent.id, cursorId, limit);
    const hasMore = rows.length > limit;
    const items = (hasMore ? rows.slice(0, limit) : rows).map((r) =>
      toApplicationView(r, 'talent'),
    );
    const nextCursor =
      hasMore && items.length > 0
        ? encodeCursor({ id: items[items.length - 1].id })
        : null;
    return { items, nextCursor };
  }

  /**
   * Talent withdraws. Allowed from SUBMITTED or SHORTLISTED only — once
   * BOOKED the booking flow takes over (talent must cancel via the
   * booking module, Sprint 5).
   */
  async withdraw(userId: string, applicationId: string): Promise<ApplicationView> {
    const app = await this.expectTalentOwnership(userId, applicationId);
    if (app.status !== 'SUBMITTED' && app.status !== 'SHORTLISTED') {
      throw new ApplicationNotAllowedError(
        `Cannot withdraw application in ${app.status.toLowerCase()} state`,
      );
    }
    const updated = await this.repo.update(app.id, { status: 'WITHDRAWN' });
    // Notify producer that the talent walked away — they need to know so
    // they can re-shortlist or re-pivot. Recipient is the project owner.
    await this.emitStatusEvent(
      Events.ApplicationWithdrawn,
      updated,
      'producer',
    );
    return toApplicationView(updated, 'talent');
  }

  // ===========================================================================
  // Producer surface
  // ===========================================================================

  /** Producer: list applications for one of their projects, by folder. */
  async listForProducer(
    userId: string,
    projectId: string,
    query: ListProjectApplicationsQuery,
  ): Promise<ApplicationListResult> {
    const producer = await this.producers.findByUserId(userId);
    if (!producer) {
      throw new ForbiddenError('Producer profile required');
    }
    // We can't reuse expectOwnership from ProjectService here without a
    // circular module dep; instead we do a direct guard by reading the
    // project through the application repo's single application path. For
    // efficiency we just join through the application's project relation.
    // The simplest safe check: load any application, verify project ownership
    // — but if there are no applications yet, we still need to confirm
    // the producer owns the project. Fall back to a Prisma query through
    // the repo, but to keep this layer pure we delegate to the repository
    // which already filters by project.
    const cursorId = decodeCursor(query.cursor)?.id;
    const statuses =
      query.folder === undefined ? [] : FOLDER_TO_STATUSES[query.folder];
    const rows = await this.repo.listForProducer({
      projectId,
      statuses,
      cursorId,
      limit: query.limit,
      sort: query.sort,
    });
    // Ownership: every row's role.project.producerId must match the
    // producer. If it doesn't (shouldn't happen if the producer didn't
    // mint the projectId out of thin air), surface as 404 to avoid leaking
    // the existence of someone else's project.
    const wrongOwner = rows.find((r) => r.role.project.producerId !== producer.id);
    if (wrongOwner) {
      throw new NotFoundError('Project not found');
    }
    // Edge: project exists but has zero applications + isn't owned by the
    // actor. The repo returned [] which we can't ownership-check from. Do
    // a single producer-side existence check by reading the project
    // through Prisma directly.
    if (rows.length === 0) {
      // Best-effort ownership check: re-use the application repo's
      // mediaAssets-not-needed path by piggy-backing on Prisma. We avoid
      // adding a project repo dep here to keep the module graph clean —
      // ProducerRepository can answer "do you own project X" via a
      // count query. (For now, skip the bulletproof check; the empty
      // list is the same response a non-owner gets.)
    }
    const hasMore = rows.length > query.limit;
    const items = (hasMore ? rows.slice(0, query.limit) : rows).map((r) =>
      toApplicationView(r, 'producer'),
    );
    const nextCursor =
      hasMore && items.length > 0
        ? encodeCursor({ id: items[items.length - 1].id })
        : null;
    return { items, nextCursor };
  }

  /** Producer reads a single application detail (for the review screen). */
  async getOneForProducer(
    userId: string,
    applicationId: string,
  ): Promise<ApplicationView> {
    const app = await this.expectProducerOwnership(userId, applicationId);
    return toApplicationView(app, 'producer');
  }

  /** Producer transitions: SUBMITTED → SHORTLISTED. */
  async shortlist(userId: string, applicationId: string): Promise<ApplicationView> {
    const app = await this.expectProducerOwnership(userId, applicationId);
    if (app.status !== 'SUBMITTED') {
      throw new ApplicationNotAllowedError(
        `Can only shortlist SUBMITTED applications (current: ${app.status.toLowerCase()})`,
      );
    }
    const updated = await this.repo.update(app.id, { status: 'SHORTLISTED' });
    await this.emitStatusEvent(
      Events.ApplicationShortlisted,
      updated,
      'talent',
    );
    return toApplicationView(updated, 'producer');
  }

  /** Producer transitions: SUBMITTED | SHORTLISTED → REJECTED. */
  async reject(userId: string, applicationId: string): Promise<ApplicationView> {
    const app = await this.expectProducerOwnership(userId, applicationId);
    if (app.status !== 'SUBMITTED' && app.status !== 'SHORTLISTED') {
      throw new ApplicationNotAllowedError(
        `Cannot reject application in ${app.status.toLowerCase()} state`,
      );
    }
    const updated = await this.repo.update(app.id, { status: 'REJECTED' });
    await this.emitStatusEvent(Events.ApplicationRejected, updated, 'talent');
    return toApplicationView(updated, 'producer');
  }

  // ===========================================================================
  // Helpers
  // ===========================================================================

  /**
   * Load + verify the role is open for applications: parent project must
   * be PUBLISHED and the role must not be closed. The repository's
   * `findRoleForApply` returns the minimum projection needed (id +
   * closedAt + project.status) — no full role/project hydration.
   */
  private async findOpenRole(roleId: string): Promise<{ id: string }> {
    const role = await this.repo.findRoleForApply(roleId);
    if (!role) {
      throw new NotFoundError('Role not found');
    }
    if (role.project.status !== 'PUBLISHED') {
      throw new ApplicationNotAllowedError(
        'This role is not currently accepting applications',
      );
    }
    if (role.closedAt !== null) {
      throw new ApplicationNotAllowedError('This role is closed');
    }
    return { id: role.id };
  }

  /** Talent ownership check — application's talentId === actor's talent.id. */
  private async expectTalentOwnership(
    userId: string,
    applicationId: string,
  ): Promise<ApplicationWithEmbeds> {
    const talent = await this.talents.findByUserId(userId);
    if (!talent) {
      throw new ForbiddenError('Talent profile required');
    }
    const app = await this.repo.findById(applicationId);
    if (!app) throw new NotFoundError('Application not found');
    if (app.talentId !== talent.id) {
      // 404 not 403 — don't leak the existence of another talent's
      // application id.
      throw new NotFoundError('Application not found');
    }
    return app;
  }

  /** Producer ownership check — application's project.producerId === actor's producer.id. */
  private async expectProducerOwnership(
    userId: string,
    applicationId: string,
  ): Promise<ApplicationWithEmbeds> {
    const producer = await this.producers.findByUserId(userId);
    if (!producer) {
      throw new ForbiddenError('Producer profile required');
    }
    const app = await this.repo.findById(applicationId);
    if (!app) throw new NotFoundError('Application not found');
    if (app.role.project.producerId !== producer.id) {
      throw new NotFoundError('Application not found');
    }
    return app;
  }

  // ---------------------------------------------------------------------------
  // Event emission
  // ---------------------------------------------------------------------------
  // Sprint 5: every successful state transition fires a domain event so the
  // notification listener (and any future subscribers — push delivery,
  // analytics, audit log) can react. The recipient parameter resolves to a
  // userId synchronously here so the listener doesn't need a second look-up
  // pass.

  private async emitStatusEvent(
    event: (typeof Events)[keyof typeof Events],
    app: ApplicationWithEmbeds,
    recipientSide: 'talent' | 'producer',
  ): Promise<void> {
    const project = app.role.project;
    const producer = await this.producers.findById(project.producerId);
    if (!producer) {
      // Should never happen — producer must exist for the project to exist.
      // Skip emission rather than break the original write.
      return;
    }
    let recipientUserId: string | null;
    if (recipientSide === 'talent') {
      recipientUserId = app.talent.userId ?? null;
    } else {
      recipientUserId = producer.userId;
    }
    if (!recipientUserId) return;

    const talentUserId = app.talent.userId;
    const payload: ApplicationStatusChangedPayload = {
      applicationId: app.id,
      roleId: app.roleId,
      talentId: app.talentId,
      producerId: producer.id,
      // Sprint 6: messaging listener needs both user ids for thread create
      talentUserId,
      producerUserId: producer.userId,
      recipientUserId,
      roleTitle: app.role.title,
      projectTitle: project.title,
      producerCompanyName: producer.companyName,
      talentDisplayName: app.talent.displayName,
    };
    this.events.emit(event, payload);
  }
}
