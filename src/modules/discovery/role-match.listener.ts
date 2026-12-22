import { Injectable, Logger } from "@nestjs/common";
import { EventEmitter2, OnEvent } from "@nestjs/event-emitter";

import type { ProjectApprovedPayload, RoleMatchedPayload } from "@shared";
import {
  categoriesMatch,
  Events,
  matchingCategories,
  normalizeTalentCategories,
  roleGenderTakes,
} from "@shared";

import { GuardianMinors } from "../guardian/guardian-minors";
import { roleAudience } from "../guardian/minor-reach";

import { DiscoveryRepository } from "./discovery.repository";

import type { Gender, TalentCategory } from "@prisma/client";
import { emitSettled } from "../../common/events/emit-settled";
import { isVerifiedProducer } from "../talent/helpers/visibility";

// =============================================================================
// RoleMatchListener — "new roles for you" job alerts.
// -----------------------------------------------------------------------------
// On project approval, match the project's open roles against search-
// visible talents by category AND gender and emit one RoleMatched event per
// talent (the notification listener renders + pushes it). One alert per
// talent per approval — never one per role — to keep the bell useful.
// Categories match by the shared rule (round 4 set 3): a MODEL role reaches
// every modeling kind, and a kind's role reaches talents still on MODEL.
//
// QA 2026-11-02:
//   - gender is advisory for applying, but an alert is the platform saying
//     "this is for you", so it never goes to a mismatched gender;
//   - a live edit sends a project back to review, so re-approval is routine
//     and used to re-alert everyone. Each (talent, role) pair is now alerted
//     at most once, ever (RoleMatchAlert); a re-approval only tells people
//     about roles they have not heard about yet.
//
// The fan-out is capped: when a match set is huge we alert the most
// recently active talents and log the truncation. Errors are swallowed —
// the approval has already committed.
// =============================================================================

/** Most-recently-active talents alerted when a match set exceeds this. */
export const ROLE_MATCH_FANOUT_CAP = 200;

type OpenRole = Awaited<
  ReturnType<DiscoveryRepository["listOpenRolesForProject"]>
>[number];

function roleFits(
  role: OpenRole,
  talent: { gender: Gender; categories: TalentCategory[] },
): boolean {
  // UX phase B3a: compared on the list shipped builds know, so a role and a
  // talent both stored OTHER still meet (roleGenderTakes).
  const genderOk = roleGenderTakes(role.gender, talent.gender);
  return (
    genderOk &&
    categoriesMatch(
      normalizeTalentCategories([role.category]),
      normalizeTalentCategories(talent.categories),
    )
  );
}

@Injectable()
export class RoleMatchListener {
  private readonly logger = new Logger(RoleMatchListener.name);

  constructor(
    private readonly repo: DiscoveryRepository,
    private readonly events: EventEmitter2,
    // UX phase B7: which roles an alert names and which minors it may reach.
    private readonly guardianMinors: GuardianMinors,
  ) {}

  @OnEvent(Events.ProjectApproved)
  async onProjectApproved(payload: ProjectApprovedPayload): Promise<void> {
    try {
      const switchOn = this.guardianMinors.isOn();
      const roles = await this.repo.listOpenRolesForProject(
        payload.projectId,
        roleAudience(switchOn, false),
      );
      if (roles.length === 0) return;

      // Every talent category any role here matches, so the query finds
      // the same talents roleFits accepts.
      const categories = matchingCategories(
        normalizeTalentCategories(roles.map((r) => r.category)),
      );
      // UX phase B3a: VERIFIED_PRODUCERS talent hears only of a verified
      // producer's roles.
      const producer = await this.repo.findProducerVerification(
        payload.producerId,
      );
      const matches = await this.repo.findMatchingTalentUsers(
        categories,
        ROLE_MATCH_FANOUT_CAP,
        payload.producerId,
        producer !== null && isVerifiedProducer(producer),
        switchOn,
      );
      if (matches.length === ROLE_MATCH_FANOUT_CAP) {
        this.logger.warn(
          `Role-match fan-out for project ${payload.projectId} hit the cap (${ROLE_MATCH_FANOUT_CAP}) — least-active matches were not alerted.`,
        );
      }
      if (matches.length === 0) return;

      const told = await this.repo.findRoleMatchAlerts(
        roles.map((r) => r.id),
        matches.map((m) => m.talentId),
      );
      const toldKeys = new Set(told.map((a) => `${a.roleId}:${a.talentId}`));

      const pending: Array<{
        match: (typeof matches)[number];
        fresh: OpenRole[];
      }> = [];
      for (const match of matches) {
        const fresh = roles.filter(
          (r) =>
            roleFits(r, match) && !toldKeys.has(`${r.id}:${match.talentId}`),
        );
        if (fresh.length > 0) pending.push({ match, fresh });
      }
      if (pending.length === 0) return;

      // Recorded before emitting: a duplicate push is worse than a missed
      // one, same rule as the saved-role deadline reminder.
      await this.repo.recordRoleMatchAlerts(
        pending.flatMap(({ match, fresh }) =>
          fresh.map((r) => ({ roleId: r.id, talentId: match.talentId })),
        ),
      );

      for (const { match, fresh } of pending) {
        // Deep-link to the first role that fits this talent.
        const matchedRole = fresh[0];
        const event: RoleMatchedPayload = {
          recipientUserId: match.userId,
          projectId: payload.projectId,
          projectTitle: matchedRole.project.title,
          roleId: matchedRole.id,
          roleTitle: matchedRole.title,
          producerCompanyName: matchedRole.project.producer.companyName,
        };
        await emitSettled(this.events, Events.RoleMatched, event);
      }
    } catch (err) {
      this.logger.error(
        `Role-match fan-out failed for project ${payload.projectId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
