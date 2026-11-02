import { Injectable } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";

import type {
  CreateInvitationInput,
  InvitationCreatedPayload,
  InvitationListResult,
  InvitationView,
  ListInvitationsQuery,
  ListSentInvitationsQuery,
  SentInvitationListResult,
} from "@shared";
import { Events, SENT_INVITATIONS_MAX } from "@shared";

import { redactContactDetails } from "../../common/anti-leakage/anti-leakage";
import { ForbiddenError, NotFoundError } from "../../common/errors/app-error";
import {
  InvitationExistsError,
  InvitationNotAllowedError,
  InvitationNotPendingError,
} from "../../common/errors/domain-errors";
import { decodeCursor, encodeCursor } from "../../common/pagination/cursor";
import { ApplicationRepository } from "../application/application.repository";
import { ConflictService } from "../availability/conflict.service";
import { ProducerRepository } from "../producer/producer.repository";
import { TalentRepository } from "../talent/talent.repository";

import { toInvitationView, toSentInvitationItem } from "./invitation.mapper";
import { InvitationRepository } from "./invitation.repository";
import { emitSettled } from "../../common/events/emit-settled";

// =============================================================================
// InvitationService — Sprint 10 invite-to-apply.
// -----------------------------------------------------------------------------
// Rules:
//   - Producers invite only to roles on their OWN published projects with
//     the role still open; anything else 404s (ownership leak guard) or
//     403s (recoverable state).
//   - Talent must be visible to this producer under the same rules as
//     search (PUBLIC, not blocked, minor-consent approved) — otherwise
//     404 so hidden profiles can't be probed via invites.
//   - One invitation ever per (role, talent); an existing application
//     also blocks (they already applied — inviting is meaningless).
//   - Acceptance is implicit: the application.submitted listener marks
//     the pair's PENDING invitation ACCEPTED (see invitation.listener).
// =============================================================================

@Injectable()
export class InvitationService {
  constructor(
    private readonly repo: InvitationRepository,
    private readonly producers: ProducerRepository,
    private readonly talents: TalentRepository,
    private readonly applications: ApplicationRepository,
    private readonly events: EventEmitter2,
    // ON-SET Phase 8: the conflict flag on each invitation card.
    private readonly conflicts: ConflictService,
  ) {}

  async invite(
    userId: string,
    input: CreateInvitationInput,
  ): Promise<InvitationView> {
    const producer = await this.producers.findByUserId(userId);
    if (!producer) throw new ForbiddenError("Producer profile required");

    const role = await this.repo.findRoleForInvite(input.roleId);
    if (!role || role.project.producerId !== producer.id) {
      throw new NotFoundError("Role not found");
    }
    if (role.project.status !== "PUBLISHED" || role.closedAt !== null) {
      throw new InvitationNotAllowedError(
        "Invitations require an open role on a published project.",
      );
    }

    const talent = await this.talents.findById(input.talentId);
    const visibleToProducer =
      talent &&
      talent.deletedAt === null &&
      talent.visibility === "PUBLIC" &&
      !talent.blockedProducers.includes(producer.id) &&
      (!talent.isMinor || talent.guardianConsentStatus === "APPROVED");
    if (!visibleToProducer) {
      throw new NotFoundError("Talent not found");
    }

    const applied = await this.applications.findByRoleAndTalent(
      input.roleId,
      input.talentId,
    );
    if (applied) {
      throw new InvitationNotAllowedError(
        "This talent has already applied to the role.",
      );
    }

    const existing = await this.repo.findByRoleAndTalent(
      input.roleId,
      input.talentId,
    );
    if (existing) {
      throw new InvitationExistsError(
        "This talent has already been invited to the role.",
      );
    }

    const created = await this.repo.create({
      roleId: input.roleId,
      talentId: input.talentId,
      producerId: producer.id,
      // Same contact-leak policy as chat and application notes: a note is
      // read before any booking, so contact details stay hidden.
      note: redactContactDetails(input.note) ?? null,
    });

    const payload: InvitationCreatedPayload = {
      invitationId: created.id,
      roleId: input.roleId,
      talentId: input.talentId,
      recipientUserId: talent.userId,
      producerCompanyName: producer.companyName,
      roleTitle: role.title,
      projectTitle: role.project.title,
    };
    await emitSettled(this.events, Events.InvitationCreated, payload);

    return toInvitationView(created);
  }

  async listMine(
    userId: string,
    query: ListInvitationsQuery,
  ): Promise<InvitationListResult> {
    const talent = await this.talents.findByUserId(userId);
    if (!talent) throw new ForbiddenError("Talent profile required");
    const cursorId = decodeCursor(query.cursor)?.id;
    const rows = await this.repo.listPendingForTalent({
      talentId: talent.id,
      cursorId,
      limit: query.limit,
    });
    const hasMore = rows.length > query.limit;
    const visible = hasMore ? rows.slice(0, query.limit) : rows;
    // ON-SET Phase 8: ONE schedule load for the whole page. An invitation the
    // talent cannot honour is precisely what they should learn before tapping
    // in, and this list is where a per-card lookup would be an N+1.
    const schedule = await this.conflicts.loadSchedule(talent.id);
    // Explicit arrow, not a bare reference: toInvitationView's second
    // parameter is the conflict info, and a point-free .map would hand it
    // the array index.
    const items = visible.map((inv) =>
      toInvitationView(
        inv,
        this.conflicts.check(schedule, {
          id: inv.role.project.id,
          shootStart: inv.role.project.shootStart,
          shootEnd: inv.role.project.shootEnd,
          shootMode: inv.role.project.shootMode,
          shootDays: inv.role.project.shootDays,
        }),
      ),
    );
    const nextCursor =
      hasMore && items.length > 0
        ? encodeCursor({ id: items[items.length - 1].id })
        : null;
    return { items, nextCursor };
  }

  /**
   * Producer-side: the invitations the caller has sent one talent, any
   * status, so the invite sheet can show "Invited" after a restart. Scoped
   * to the caller's producer id — a talentId of someone they never invited
   * simply returns no items (no visibility oracle).
   */
  async listSent(
    userId: string,
    query: ListSentInvitationsQuery,
  ): Promise<SentInvitationListResult> {
    const producer = await this.producers.findByUserId(userId);
    if (!producer) throw new ForbiddenError("Producer profile required");
    const rows = await this.repo.listSentByProducer({
      producerId: producer.id,
      talentId: query.talentId,
      roleId: query.roleId,
      limit: SENT_INVITATIONS_MAX,
    });
    return { items: rows.map(toSentInvitationItem) };
  }

  async decline(userId: string, invitationId: string): Promise<InvitationView> {
    const talent = await this.talents.findByUserId(userId);
    if (!talent) throw new ForbiddenError("Talent profile required");
    const invitation = await this.repo.findById(invitationId);
    if (!invitation || invitation.talentId !== talent.id) {
      throw new NotFoundError("Invitation not found");
    }
    if (invitation.status !== "PENDING") {
      throw new InvitationNotPendingError(
        "This invitation has already been answered.",
      );
    }
    await this.repo.decline(invitationId);
    const refreshed = await this.repo.findById(invitationId);
    if (!refreshed) throw new NotFoundError("Invitation not found");
    return toInvitationView(refreshed);
  }
}
