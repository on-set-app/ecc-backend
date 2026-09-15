import { Injectable, Logger } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";

import {
  Events,
  type ProfileUpdatedPayload,
  type RoleSkillsUpdatedPayload,
} from "@shared";

import { ApplicationService } from "./application.service";

// =============================================================================
// ApplicationListener (ON-SET Phase 9) — keeps the applicant ranking honest
// when a talent edits their own profile.
// -----------------------------------------------------------------------------
// `Application.requiredSkillHits` / `preferredSkillHits` are denormalised
// sort keys, frozen at apply time. The role side of that comparison cannot
// drift — `updateRole` is DRAFT-only and a DRAFT project has no applications
// — so the talent side is the only thing that can go stale.
//
// It is worth listening for because the drift runs against the weaker party:
// a talent who adds a skill they genuinely have would otherwise keep ranking
// on every application already sent as though they had never added it, with
// no way to see that it happened or to fix it.
//
// `ProfileUpdated` has been declared in the events module since Sprint 1 and
// was never emitted or listened to. This is what it is for.
// =============================================================================
@Injectable()
export class ApplicationListener {
  private readonly logger = new Logger(ApplicationListener.name);

  constructor(private readonly applications: ApplicationService) {}

  @OnEvent(Events.ProfileUpdated)
  async onProfileUpdated(payload: ProfileUpdatedPayload): Promise<void> {
    // Producer profiles carry no skills; only the talent side re-scores.
    if (!payload.talentId || !payload.skills) return;
    try {
      const corrected = await this.applications.rescoreForTalent(
        payload.talentId,
        payload.skills,
      );
      if (corrected > 0) {
        this.logger.log(
          `Re-scored ${corrected} application(s) for talent ${payload.talentId}`,
        );
      }
    } catch (error) {
      // A ranking correction is not worth failing a profile save over. The
      // next skill edit retries it, and the stale value is a rank, not data
      // the talent can see or lose.
      this.logger.warn(
        `Failed to re-score applications for talent ${payload.talentId}: ${String(error)}`,
      );
    }
  }

  @OnEvent(Events.RoleSkillsUpdated)
  async onRoleSkillsUpdated(payload: RoleSkillsUpdatedPayload): Promise<void> {
    try {
      const corrected = await this.applications.rescoreForRole(payload.roleId);
      if (corrected > 0) {
        this.logger.log(
          `Re-scored ${corrected} application(s) for role ${payload.roleId}`,
        );
      }
    } catch (error) {
      this.logger.warn(
        `Failed to re-score applications for role ${payload.roleId}: ${String(error)}`,
      );
    }
  }
}
