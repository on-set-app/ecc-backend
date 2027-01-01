import { Injectable } from "@nestjs/common";

import {
  ProjectActions,
  type MarkTabBadgeSeenInput,
  type TabBadges,
} from "@shared";

import { ForbiddenError, NotFoundError } from "../../common/errors/app-error";
import type { AuthUser } from "../../common/decorators/current-user.decorator";
import { MessagingService } from "../messaging/messaging.service";
import { ProjectService } from "../project/project.service";
import { ProjectAccessService } from "../project-team/project-access.service";

import {
  TabBadgesRepository,
  type BadgeProducer,
  type BadgeTalent,
} from "./tab-badges.repository";

// =============================================================================
// TabBadgesService — GET /v1/me/badges and POST /v1/me/badges/seen (Update 5).
// -----------------------------------------------------------------------------
// One light call for every tab number. The side is the profile the account
// has (talent or producer, as MessagingService resolves it); an account with
// no profile yet gets zeroes for its role's tabs. The counts run in
// parallel. What each counts, and what clears it, is documented on the
// shared TabBadges DTO (src/shared/dto/badges.ts).
// =============================================================================

@Injectable()
export class TabBadgesService {
  constructor(
    private readonly repo: TabBadgesRepository,
    private readonly messaging: MessagingService,
    private readonly access: ProjectAccessService,
    private readonly projects: ProjectService,
  ) {}

  async get(user: AuthUser): Promise<TabBadges> {
    const talent = await this.repo.findTalent(user.userId);
    if (talent) return this.forTalent(talent);
    const producer = await this.repo.findProducer(user.userId);
    if (producer) return this.forProducer(user.userId, producer);
    // No profile yet: nothing to count, in the layout of the account's role.
    return {
      messages: 0,
      roles: user.role === "TALENT" ? 0 : null,
      today: user.role === "TALENT" ? 0 : null,
      projects: user.role === "PRODUCER" ? 0 : null,
    };
  }

  async markSeen(
    user: AuthUser,
    input: MarkTabBadgeSeenInput,
  ): Promise<TabBadges> {
    const now = new Date();
    if (input.tab === "roles") {
      const talent = await this.repo.findTalent(user.userId);
      if (!talent) throw new ForbiddenError("Talent profile required");
      await this.repo.markInvitationsSeen(talent.id, now);
    } else {
      const producer = await this.repo.findProducer(user.userId);
      if (!producer) throw new ForbiddenError("Producer profile required");
      if (input.roleId) {
        // The project cards' own "seen" for that role, with its access check
        // (owner or any team member; 404 otherwise, so a probe cannot learn
        // which role ids exist).
        const projectId = await this.repo.findRoleProjectId(input.roleId);
        if (!projectId) throw new NotFoundError("Role not found");
        await this.projects.markApplicationsSeen(user.userId, projectId, {
          roleId: input.roleId,
        });
      } else {
        await this.repo.markApplicantsSeen(producer.id, now);
      }
    }
    return this.get(user);
  }

  private async forTalent(talent: BadgeTalent): Promise<TabBadges> {
    const [messages, roles, today] = await Promise.all([
      this.messaging.unreadChatCount("TALENT", talent.id),
      this.repo.countRoles(talent),
      this.repo.countToday(talent),
    ]);
    return { messages, roles, today, projects: null };
  }

  private async forProducer(
    userId: string,
    producer: BadgeProducer,
  ): Promise<TabBadges> {
    const [messages, projects] = await Promise.all([
      this.messaging.unreadChatCount("PRODUCER", producer.id),
      this.access
        .memberProjects(userId, ProjectActions.APPLICANT_VIEW)
        .then((refs) =>
          this.repo.countProjects(
            producer,
            refs.map((ref) => ref.id),
          ),
        ),
    ]);
    return { messages, roles: null, today: null, projects };
  }
}
