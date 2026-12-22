import { Injectable } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import type { TalentProfile } from "@prisma/client";

import type {
  CreateInvitationInput,
  InvitationCreatedPayload,
  InvitationListResult,
  InvitationRefusalReason,
  InvitationView,
  InviteRolesResult,
  ListInvitationsQuery,
  ListInviteRolesQuery,
  ListSentInvitationsQuery,
  SentInvitationListResult,
} from "@shared";
import {
  Events,
  INVITE_ROLES_MAX,
  ProjectActions,
  SENT_INVITATIONS_MAX,
} from "@shared";

import { redactContactDetails } from "../../common/anti-leakage/anti-leakage";
import { ForbiddenError, NotFoundError } from "../../common/errors/app-error";
import {
  InvitationNotAllowedError,
  InvitationNotPendingError,
} from "../../common/errors/domain-errors";
import { isUniqueViolation } from "../../common/errors/prisma-errors";
import { decodeCursor, encodeCursor } from "../../common/pagination/cursor";
import { ApplicationRepository } from "../application/application.repository";
import { roleNotOpenReason } from "../application/role-open";
import { talentHasNotBlocked } from "../booking/booking-closed";
import { GuardianMinors } from "../guardian/guardian-minors";
import {
  ageGroupRefusal,
  minorReachable,
  producerVerifiedNow,
} from "../guardian/minor-reach";
import { ProducerRepository } from "../producer/producer.repository";
import { ProjectAccessService } from "../project-team/project-access.service";
import { isListedFor, isVerifiedProducer } from "../talent/helpers/visibility";
import { TalentRepository } from "../talent/talent.repository";
import { TalentService } from "../talent/talent.service";
import type { PolicyProfile } from "../verification/producer-verification.policy";

import {
  toInvitationView,
  toInviteRoleItem,
  toSentInvitationItem,
} from "./invitation.mapper";
import {
  InvitationRepository,
  type InvitationWithEmbeds,
  type RoleForInvite,
} from "./invitation.repository";
import { emitSettled } from "../../common/events/emit-settled";

// =============================================================================
// InvitationService — Sprint 10 invite-to-apply.
// -----------------------------------------------------------------------------
// Rules:
//   - Producers invite only to their OWN roles, or (UX phase B6) the roles
//     of a project whose team they are on with TALENT_INVITE (else 404,
//     ownership leak guard), that are open: a talent could apply right now
//     (roleNotOpenReason) — else 403 INVITATION_NOT_ALLOWED ROLE_NOT_OPEN.
//     A team member's invitation is the project's (its producerId), and
//     the talent rule below holds for the project's producer and the
//     member's own.
//   - Talent must be visible to this producer under the same rules as
//     search (PUBLIC, not blocked, minor-consent approved) — otherwise
//     404 so hidden profiles can't be probed via invites.
//   - One invitation ever per (role, talent): 403 ALREADY_INVITED; an
//     existing application also blocks: 403 ALREADY_APPLIED.
//   - Acceptance is implicit: the application.submitted listener marks
//     the pair's PENDING invitation ACCEPTED (see invitation.listener).
// Contract: docs/round-4/simplification/01-invite-status.md.
// =============================================================================

/** 403 INVITATION_NOT_ALLOWED with `params.reason`. */
function refuse(
  reason: InvitationRefusalReason,
  message: string,
): InvitationNotAllowedError {
  return new InvitationNotAllowedError(message, undefined, { reason });
}

/** The pair already has an invitation (any status), found or raced. */
function alreadyInvited(): InvitationNotAllowedError {
  return refuse(
    "ALREADY_INVITED",
    "This talent has already been invited to the role.",
  );
}

/**
 * POST /v1/invitations' talent rule: may this producer invite the talent?
 * The search predicates: PUBLIC (UX phase B3a: or VERIFIED_PRODUCERS, for a
 * verified producer), not deleted, has not blocked the producer, a minor
 * only as the search allows (minorReachable, UX phase B7: with the switch
 * on, a guardian-managed child for a producer verified now).
 */
function invitableBy(
  talent: Pick<
    TalentProfile,
    | "deletedAt"
    | "visibility"
    | "blockedProducers"
    | "isMinor"
    | "guardianConsentStatus"
    | "guardianSetupAt"
  >,
  producer: { readonly id: string } & PolicyProfile,
  guardianMinors: boolean,
  now: Date = new Date(),
): boolean {
  const producerId = producer.id;
  return (
    talent.deletedAt === null &&
    isListedFor(talent.visibility, isVerifiedProducer(producer, now)) &&
    !talent.blockedProducers.includes(producerId) &&
    minorReachable(talent, {
      switchOn: guardianMinors,
      verifiedProducer: producerVerifiedNow(producer, now),
    })
  );
}

/** UX phase B6: the project's producer, as invitableBy reads it. */
function projectProducerOf(
  role: RoleForInvite,
): { readonly id: string } & PolicyProfile {
  return { id: role.project.producerId, ...role.project.producer };
}

@Injectable()
export class InvitationService {
  constructor(
    private readonly repo: InvitationRepository,
    private readonly producers: ProducerRepository,
    private readonly talents: TalentRepository,
    private readonly applications: ApplicationRepository,
    private readonly events: EventEmitter2,
    // The producer's GET /v1/talents/:id gate, for the invite sheet.
    private readonly talentViews: TalentService,
    // UX phase B6: the owner or a team member whose permission allows it.
    private readonly access: ProjectAccessService,
    // UX phase B7: minors and roles for them.
    private readonly guardianMinors: GuardianMinors,
  ) {}

  async invite(
    userId: string,
    input: CreateInvitationInput,
  ): Promise<InvitationView> {
    const producer = await this.producers.findByUserId(userId);
    if (!producer) throw new ForbiddenError("Producer profile required");

    const role = await this.repo.findRoleForInvite(input.roleId);
    if (!role) throw new NotFoundError("Role not found");
    await this.access.check(
      userId,
      producer.id,
      { id: role.projectId, producerId: role.project.producerId },
      ProjectActions.TALENT_INVITE,
      "Role not found",
    );
    const projectProducerId = role.project.producerId;
    const switchOn = this.guardianMinors.isOn();
    // A role a talent could not apply to is not invitable either.
    if (
      roleNotOpenReason(role, new Date(), { guardianMinors: switchOn }) !== null
    ) {
      throw refuse(
        "ROLE_NOT_OPEN",
        "Invitations require a role that is open to applications.",
      );
    }

    const talent = await this.talents.findById(input.talentId);
    // UX phase B6: invitable for the acting producer and, when a team member
    // invites, for the project's producer too, in whose name the invite goes
    // (UX phase B3a: listed for each; UX phase B7: a child reachable by
    // each, so both must be verified producers).
    if (
      !talent ||
      !invitableBy(talent, producer, switchOn) ||
      (projectProducerId !== producer.id &&
        !invitableBy(talent, projectProducerOf(role), switchOn))
    ) {
      throw new NotFoundError("Talent not found");
    }
    // UX phase B7: a minor only to a role for guardian-managed minors, an
    // adult only to any other role.
    if (switchOn && ageGroupRefusal(talent, role) !== null) {
      throw refuse(
        "AGE_GROUP_MISMATCH",
        "This role is not for this talent's age group.",
      );
    }

    const applied = await this.applications.findByRoleAndTalent(
      input.roleId,
      input.talentId,
    );
    if (applied) {
      throw refuse(
        "ALREADY_APPLIED",
        "This talent has already applied to the role.",
      );
    }

    const existing = await this.repo.findByRoleAndTalent(
      input.roleId,
      input.talentId,
    );
    if (existing) throw alreadyInvited();

    let created: InvitationWithEmbeds;
    try {
      created = await this.repo.create({
        roleId: input.roleId,
        talentId: input.talentId,
        producerId: projectProducerId,
        // Same contact-leak policy as chat and application notes: a note is
        // read before any booking, so contact details stay hidden.
        note: redactContactDetails(input.note) ?? null,
      });
    } catch (err) {
      // Parallel invites all pass the check above; the (roleId, talentId)
      // unique key settles it. Same answer as the check.
      if (isUniqueViolation(err)) throw alreadyInvited();
      throw err;
    }

    const payload: InvitationCreatedPayload = {
      invitationId: created.id,
      roleId: input.roleId,
      talentId: input.talentId,
      recipientUserId: talent.userId,
      producerCompanyName: role.project.producer.companyName,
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
    const items = visible.map((inv) => toInvitationView(inv));
    const nextCursor =
      hasMore && items.length > 0
        ? encodeCursor({ id: items[items.length - 1].id })
        : null;
    return { items, nextCursor };
  }

  /**
   * Producer-side: the invitations the caller has sent one talent, any
   * status, so the invite sheet can show "Invited" after a restart. Scoped
   * to the caller's producer id and (UX phase B6) the projects they may
   * invite to as a team member — a talentId of someone never invited there
   * simply returns no items (no visibility oracle).
   */
  async listSent(
    userId: string,
    query: ListSentInvitationsQuery,
  ): Promise<SentInvitationListResult> {
    const producer = await this.producers.findByUserId(userId);
    if (!producer) throw new ForbiddenError("Producer profile required");
    const memberIds = await this.memberProjectIds(userId);
    const rows = await this.repo.listSentByProducer({
      scope:
        memberIds.length > 0
          ? {
              OR: [
                { producerId: producer.id },
                // A talent who blocked the member's own producer profile
                // is out of that member's sight.
                {
                  role: { projectId: { in: memberIds } },
                  talent: talentHasNotBlocked(producer.id),
                },
              ],
            }
          : { producerId: producer.id },
      talentId: query.talentId,
      roleId: query.roleId,
      limit: SENT_INVITATIONS_MAX,
    });
    return { items: rows.map(toSentInvitationItem) };
  }

  /**
   * Producer-side invite sheet: each open role of the caller (a talent could
   * apply right now) with this talent's relation to it — APPLIED (any
   * application status) over INVITED (any invitation status) over NONE.
   * Gated exactly like GET /v1/talents/:id for this producer. canInvite is
   * POST /v1/invitations' talent rule: the gate also lets a producer open a
   * non-PUBLIC applicant, who still cannot be invited. UX phase B6: the
   * roles of projects the caller may invite to as a team member too, less
   * those whose producer the talent blocked or (UX phase B3a) is not listed
   * for (an invite there answers 404).
   */
  async listInviteRoles(
    userId: string,
    query: ListInviteRolesQuery,
  ): Promise<InviteRolesResult> {
    const producer = await this.producers.findByUserId(userId);
    if (!producer) throw new ForbiddenError("Producer profile required");
    const talent = await this.talentViews.assertProducerMayViewById(
      query.talentId,
      userId,
    );

    const now = new Date();
    const memberIds = await this.memberProjectIds(userId);
    const switchOn = this.guardianMinors.isOn();
    const candidates = await this.repo.listOpenRoleCandidates(
      memberIds.length > 0
        ? { OR: [{ producerId: producer.id }, { id: { in: memberIds } }] }
        : { producerId: producer.id },
      INVITE_ROLES_MAX,
    );
    // UX phase B7: with the switch on, only the roles for the talent's age
    // group (a minor's are the roles for guardian-managed minors).
    const roles = candidates.filter(
      (role) =>
        roleNotOpenReason(role, now, { guardianMinors: switchOn }) === null &&
        (!switchOn || ageGroupRefusal(talent, role, now) === null) &&
        (role.project.producerId === producer.id ||
          (!talent.blockedProducers.includes(role.project.producerId) &&
            isListedFor(
              talent.visibility,
              isVerifiedProducer(role.project.producer, now),
            ) &&
            minorReachable(talent, {
              switchOn,
              verifiedProducer: producerVerifiedNow(role.project.producer, now),
            }))),
    );
    const roleIds = roles.map((role) => role.id);
    const [applications, invitations] =
      roleIds.length === 0
        ? [[], []]
        : await Promise.all([
            this.repo.findApplicationsForTalent(talent.id, roleIds),
            this.repo.findInvitationsForTalent(talent.id, roleIds),
          ]);
    const applicationIdByRole = new Map(
      applications.map((app) => [app.roleId, app.id]),
    );
    const invitedAtByRole = new Map(
      invitations.map((inv) => [inv.roleId, inv.createdAt]),
    );

    return {
      talentId: talent.id,
      canInvite: invitableBy(talent, producer, switchOn, now),
      items: roles.map((role) =>
        toInviteRoleItem(
          role,
          applicationIdByRole.get(role.id) ?? null,
          invitedAtByRole.get(role.id) ?? null,
        ),
      ),
    };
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

  /** UX phase B6: the projects the caller may invite to as a team member. */
  private async memberProjectIds(userId: string): Promise<string[]> {
    const projects = await this.access.memberProjects(
      userId,
      ProjectActions.TALENT_INVITE,
    );
    return projects.map((project) => project.id);
  }
}
