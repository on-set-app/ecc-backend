import { Inject, Injectable, Logger } from "@nestjs/common";
import type { ProjectInvite } from "@prisma/client";

import {
  NotificationTypes,
  PROJECT_INVITE_TTL_DAYS,
  PROJECT_TEAM_INVITES_LISTED,
  PROJECT_TEAM_MAX,
  ProjectActions,
  ProjectInviteStatuses,
  ProjectPermissions,
  Roles,
  type CreateProjectInviteInput,
  type MyProjectInviteListResult,
  type MyProjectInviteView,
  type ProjectInviteView,
  type ProjectTeamMemberView,
  type ProjectTeamView,
  type ProjectView,
  type UpdateProjectMemberInput,
} from "@shared";

import { NotFoundError } from "../../common/errors/app-error";
import { ProducerProfileRequiredError } from "../../common/errors/domain-errors";
import { toLoginLocale } from "../auth/auth.service";
import { redactEmail } from "../auth/email/redact-email";
import { EMAIL_PORT, type EmailPort } from "../auth/ports/email.port";
import { NotificationSender } from "../notification/notification.sender";
import { ProjectService } from "../project/project.service";

import { ProjectAccessService } from "./project-access.service";
import {
  ProjectTeamRepository,
  type MyProjectInviteRow,
  type ProjectMemberRow,
  type SentInvite,
} from "./project-team.repository";
import { ProjectInviteEmailUnverifiedError } from "./project-team.errors";

/** The owner as `ProjectTeamRepository.findUser` reads them. */
type OwnerRow = NonNullable<
  Awaited<ReturnType<ProjectTeamRepository["findUser"]>>
>;

/** `DELETE .../team/members/me`: the caller leaves the team. */
const SELF = "me";

// =============================================================================
// ProjectTeamService — UX phase B6 (docs/ux-phase/B6-project-team.md).
// -----------------------------------------------------------------------------
// The owner manages the team (TEAM_MANAGE); everyone on it can see it
// (TEAM_VIEW); a member can leave (TEAM_LEAVE). Invites go by email:
//   - creating or resending one answers the same whether or not the address
//     has an account (no enumeration). The email always goes out (no link,
//     nothing to sign in with); a bell row only reaches a producer account
//     that has proven the address.
//   - only the proven owner of the address sees, accepts or declines it; any
//     other caller gets the 404 an unknown id gets.
// Row rules and races live in ProjectTeamRepository.
// =============================================================================
@Injectable()
export class ProjectTeamService {
  private readonly logger = new Logger(ProjectTeamService.name);

  constructor(
    private readonly repo: ProjectTeamRepository,
    private readonly access: ProjectAccessService,
    private readonly projects: ProjectService,
    private readonly notifications: NotificationSender,
    @Inject(EMAIL_PORT) private readonly email: EmailPort,
  ) {}

  async getTeam(userId: string, projectId: string): Promise<ProjectTeamView> {
    const { permission } = await this.access.checkById(
      userId,
      projectId,
      ProjectActions.TEAM_VIEW,
    );
    const isOwner = permission === ProjectPermissions.Owner;
    const [team, invites] = await Promise.all([
      this.repo.findTeam(projectId),
      isOwner
        ? this.repo.listInvites(projectId, PROJECT_TEAM_INVITES_LISTED)
        : null,
    ]);
    if (!team) throw new NotFoundError("Project not found");
    const now = new Date();
    return {
      projectId,
      myPermission: permission,
      maxTeamSize: PROJECT_TEAM_MAX,
      owner: {
        userId: team.producer.userId,
        name: team.producer.companyName,
        logoUrl: team.producer.logoUrl,
        permission: ProjectPermissions.Owner,
      },
      members: team.members.map((m) => toMemberView(m, isOwner)),
      invites: invites?.map((i) => toInviteView(i, now)) ?? null,
    };
  }

  async createInvite(
    userId: string,
    projectId: string,
    input: CreateProjectInviteInput,
  ): Promise<ProjectInviteView> {
    const { ownerUserId } = await this.access.checkById(
      userId,
      projectId,
      ProjectActions.TEAM_MANAGE,
    );
    const owner = await this.expectProvenOwner(ownerUserId);
    const now = new Date();
    const sent = await this.repo.createInvite({
      projectId,
      ownerUserId,
      email: input.email,
      permission: input.permission,
      now,
    });
    await this.deliver(sent, owner, now);
    return toInviteView(sent.invite, now);
  }

  async resendInvite(
    userId: string,
    projectId: string,
    inviteId: string,
  ): Promise<ProjectInviteView> {
    const { ownerUserId } = await this.access.checkById(
      userId,
      projectId,
      ProjectActions.TEAM_MANAGE,
    );
    const owner = await this.expectProvenOwner(ownerUserId);
    const now = new Date();
    const sent = await this.repo.resendInvite(projectId, inviteId, now);
    await this.deliver(sent, owner, now);
    return toInviteView(sent.invite, now);
  }

  async revokeInvite(
    userId: string,
    projectId: string,
    inviteId: string,
  ): Promise<void> {
    await this.access.checkById(userId, projectId, ProjectActions.TEAM_MANAGE);
    await this.repo.revokeInvite(projectId, inviteId, new Date());
  }

  async updateMember(
    userId: string,
    projectId: string,
    memberUserId: string,
    input: UpdateProjectMemberInput,
  ): Promise<ProjectTeamMemberView> {
    await this.access.checkById(userId, projectId, ProjectActions.TEAM_MANAGE);
    const member = await this.repo.updateMemberPermission(
      projectId,
      memberUserId,
      input.permission,
    );
    if (!member) throw new NotFoundError("Member not found");
    return toMemberView(member, true);
  }

  /**
   * The owner removes a member, or a member (`me`) leaves. The client links
   * they made on the project are turned off with it.
   */
  async removeMember(
    userId: string,
    projectId: string,
    memberUserId: string,
  ): Promise<void> {
    const leaving = memberUserId === SELF || memberUserId === userId;
    await this.access.checkById(
      userId,
      projectId,
      leaving ? ProjectActions.TEAM_LEAVE : ProjectActions.TEAM_MANAGE,
    );
    const removed = await this.repo.removeMember(
      projectId,
      leaving ? userId : memberUserId,
      new Date(),
    );
    if (!removed) throw new NotFoundError("Member not found");
  }

  async listMyInvites(userId: string): Promise<MyProjectInviteListResult> {
    const email = await this.provenEmail(userId);
    if (email === null) return { emailVerified: false, items: [] };
    const rows = await this.repo.listPendingForEmail(email, new Date());
    return { emailVerified: true, items: rows.map(toMyInviteView) };
  }

  async accept(userId: string, inviteId: string): Promise<ProjectView> {
    const user = await this.repo.findUser(userId);
    if (!user?.producerProfile) {
      throw new ProducerProfileRequiredError("Producer profile required");
    }
    const email = provenEmailOf(user);
    if (email === null) throw new NotFoundError("Invite not found");
    const accepted = await this.repo.acceptInvite({
      inviteId,
      email,
      userId,
      now: new Date(),
    });
    await this.notifications.send({
      type: NotificationTypes.ProjectTeamJoined,
      recipientUserId: accepted.ownerUserId,
      tokens: {
        producer: user.producerProfile.companyName,
        project: accepted.projectTitle,
      },
      subjectType: "project",
      subjectId: accepted.projectId,
      actionRoute: `/projects/${accepted.projectId}/team`,
    });
    return this.projects.getOne(userId, accepted.projectId);
  }

  async decline(userId: string, inviteId: string): Promise<void> {
    const email = await this.provenEmail(userId);
    if (email === null) throw new NotFoundError("Invite not found");
    await this.repo.declineInvite(inviteId, email, new Date());
  }

  /** The caller's sign-in email once they have proven it, else null. */
  private async provenEmail(userId: string): Promise<string | null> {
    const user = await this.repo.findUser(userId);
    return user ? provenEmailOf(user) : null;
  }

  /**
   * The owner, who must have proven their own sign-in email before their
   * name goes out to other people's inboxes (403 otherwise).
   */
  private async expectProvenOwner(ownerUserId: string): Promise<OwnerRow> {
    const owner = await this.repo.findUser(ownerUserId);
    if (!owner || provenEmailOf(owner) === null) {
      throw new ProjectInviteEmailUnverifiedError(
        "Confirm your email first",
        "Confirm your email address before inviting people to a team. Signing in once with a code sent to it does that.",
      );
    }
    return owner;
  }

  /**
   * The invite email, then a bell row when the address is a producer account
   * that has proven it. Best effort: the invite stands and the owner can
   * resend when the email provider refuses. The answer is the same whatever
   * happens here (no enumeration): the email is skipped silently once the
   * address had its daily share from every inviter together, and the bell
   * row is not waited for.
   */
  private async deliver(
    sent: SentInvite,
    owner: OwnerRow,
    now: Date,
  ): Promise<void> {
    const { invite } = sent;
    const [account, held] = await Promise.all([
      this.repo.findAccountByEmail(invite.email),
      this.repo.isHeldAccountEmail(invite.email),
    ]);
    // Update 5: an account deleted this week gets no email; the invite
    // stands and is there if it is restored.
    const slot = held
      ? false
      : await this.repo.takeInviteEmailSlot(invite.email, now);
    if (held) {
      this.logger.log(
        `Project invite email to ${redactEmail(invite.email)} skipped: account deleted`,
      );
    } else if (!slot) {
      this.logger.log(
        `Project invite email to ${redactEmail(invite.email)} skipped: daily cap for the address`,
      );
    } else {
      try {
        await this.email.sendProjectInvite({
          to: invite.email,
          companyName: sent.companyName,
          projectTitle: sent.titleReviewed ? sent.projectTitle : null,
          permission: invite.permission,
          locale: toLoginLocale(account?.locale ?? owner.locale),
          expiresInDays: PROJECT_INVITE_TTL_DAYS,
        });
      } catch (err) {
        this.logger.warn(
          `Project invite email to ${redactEmail(invite.email)} failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
    if (account?.role === Roles.PRODUCER && account.emailVerifiedAt) {
      // NotificationSender never throws.
      void this.notifications.send({
        type: NotificationTypes.ProjectTeamInvite,
        recipientUserId: account.id,
        tokens: { producer: sent.companyName, project: sent.projectTitle },
        subjectType: "project",
        subjectId: invite.projectId,
        actionRoute: "/project-invites",
      });
    }
  }
}

function provenEmailOf(user: {
  email: string | null;
  emailVerifiedAt: Date | null;
}): string | null {
  return user.email !== null && user.emailVerifiedAt !== null
    ? user.email
    : null;
}

/** A PENDING invite past its expiry reads EXPIRED. */
function toInviteView(invite: ProjectInvite, now: Date): ProjectInviteView {
  const expired =
    invite.status === ProjectInviteStatuses.Pending && invite.expiresAt <= now;
  return {
    id: invite.id,
    projectId: invite.projectId,
    email: invite.email,
    permission: invite.permission,
    status: expired ? ProjectInviteStatuses.Expired : invite.status,
    expiresAt: invite.expiresAt.toISOString(),
    lastSentAt: invite.lastSentAt.toISOString(),
    sendCount: invite.sendCount,
    respondedAt: invite.respondedAt?.toISOString() ?? null,
    createdAt: invite.createdAt.toISOString(),
  };
}

/** `withEmail`: the owner's view (they invited the member by it). */
function toMemberView(
  member: ProjectMemberRow,
  withEmail: boolean,
): ProjectTeamMemberView {
  const profile = member.user.producerProfile;
  return {
    userId: member.userId,
    name: profile?.companyName ?? "",
    logoUrl: profile?.logoUrl ?? null,
    permission: member.permission,
    joinedAt: member.createdAt.toISOString(),
    ...(withEmail && member.user.email !== null
      ? { email: member.user.email }
      : {}),
  };
}

function toMyInviteView(row: MyProjectInviteRow): MyProjectInviteView {
  return {
    id: row.id,
    projectId: row.projectId,
    projectTitle: row.project.title,
    ownerName: row.project.producer.companyName,
    ownerLogoUrl: row.project.producer.logoUrl,
    permission: row.permission,
    invitedAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
  };
}
