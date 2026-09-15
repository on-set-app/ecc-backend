import { Injectable, Logger } from "@nestjs/common";
import { EventEmitter2, OnEvent } from "@nestjs/event-emitter";

import type { ProjectApprovedPayload, RoleMatchedPayload } from "@shared";
import { Events } from "@shared";

import { DiscoveryRepository } from "./discovery.repository";

import type { TalentCategory } from "@prisma/client";

// =============================================================================
// RoleMatchListener — "new roles for you" job alerts.
// -----------------------------------------------------------------------------
// On project approval, match the project's open roles against search-
// visible talents by category and emit one RoleMatched event per talent
// (the notification listener renders + pushes it). One alert per talent
// per project — never one per role — to keep the bell useful.
//
// The fan-out is capped: when a match set is huge we alert the most
// recently active talents and log the truncation. Errors are swallowed —
// the approval has already committed.
// =============================================================================

/** Most-recently-active talents alerted when a match set exceeds this. */
export const ROLE_MATCH_FANOUT_CAP = 200;

@Injectable()
export class RoleMatchListener {
  private readonly logger = new Logger(RoleMatchListener.name);

  constructor(
    private readonly repo: DiscoveryRepository,
    private readonly events: EventEmitter2,
  ) {}

  @OnEvent(Events.ProjectApproved)
  async onProjectApproved(payload: ProjectApprovedPayload): Promise<void> {
    try {
      const roles = await this.repo.listOpenRolesForProject(payload.projectId);
      if (roles.length === 0) return;

      const categories = [
        ...new Set(roles.map((r) => r.category as TalentCategory)),
      ];
      const matches = await this.repo.findMatchingTalentUsers(
        categories,
        ROLE_MATCH_FANOUT_CAP,
      );
      if (matches.length === ROLE_MATCH_FANOUT_CAP) {
        this.logger.warn(
          `Role-match fan-out for project ${payload.projectId} hit the cap (${ROLE_MATCH_FANOUT_CAP}) — least-active matches were not alerted.`,
        );
      }

      for (const match of matches) {
        // Deep-link to the first role that actually matches this talent's
        // categories so the tap lands on something relevant.
        const matchedRole =
          roles.find((r) =>
            match.categories.includes(r.category as TalentCategory),
          ) ?? roles[0];
        const event: RoleMatchedPayload = {
          recipientUserId: match.userId,
          projectId: payload.projectId,
          projectTitle: matchedRole.project.title,
          roleId: matchedRole.id,
          roleTitle: matchedRole.title,
          producerCompanyName: matchedRole.project.producer.companyName,
        };
        this.events.emit(Events.RoleMatched, event);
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
