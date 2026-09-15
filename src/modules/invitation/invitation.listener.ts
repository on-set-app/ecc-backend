import { Injectable, Logger } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";

import type { ApplicationSubmittedPayload } from "@shared";
import { Events } from "@shared";

import { InvitationRepository } from "./invitation.repository";

// =============================================================================
// InvitationListener — implicit acceptance.
// -----------------------------------------------------------------------------
// When a talent applies to a role they were invited to, the PENDING
// invitation flips to ACCEPTED. updateMany no-ops when there is no
// pending invitation, so ordinary applications cost one indexed UPDATE.
// Errors are swallowed: the application write has already committed.
// =============================================================================

@Injectable()
export class InvitationListener {
  private readonly logger = new Logger(InvitationListener.name);

  constructor(private readonly repo: InvitationRepository) {}

  @OnEvent(Events.ApplicationSubmitted)
  async onApplicationSubmitted(
    payload: ApplicationSubmittedPayload,
  ): Promise<void> {
    try {
      await this.repo.markAcceptedByPair(payload.roleId, payload.talentId);
    } catch (err) {
      this.logger.error(
        `Failed to mark invitation accepted for role ${payload.roleId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
