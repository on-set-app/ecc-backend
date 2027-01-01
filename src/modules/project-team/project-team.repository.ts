import { createHash } from "node:crypto";

import { Injectable } from "@nestjs/common";
import {
  Prisma,
  type ProjectInvite,
  type ProjectMemberPermission,
  type UserRole,
} from "@prisma/client";

import {
  PROJECT_INVITE_EMAILS_PER_ADDRESS_PER_DAY,
  PROJECT_INVITE_MAX_SENDS,
  PROJECT_INVITE_RESEND_COOLDOWN_SECONDS,
  PROJECT_INVITE_TTL_DAYS,
  PROJECT_INVITES_PER_DAY,
  PROJECT_TEAM_MAX,
  ProjectInviteStatuses,
  ProjectPermissions,
  type ProjectInviteStatus,
} from "@shared";

import { NotFoundError } from "../../common/errors/app-error";
import { isUniqueViolation } from "../../common/errors/prisma-errors";
import { PrismaService } from "../../infra/prisma/prisma.service";

import {
  ProjectInviteExistsError,
  ProjectInviteNotPendingError,
  ProjectInviteSendLimitError,
  ProjectMemberExistsError,
  ProjectTeamFullError,
} from "./project-team.errors";

const DAY_MS = 24 * 60 * 60 * 1000;

/** A person on the team as the team screen shows them. */
const PERSON_SELECT = {
  email: true,
  producerProfile: { select: { companyName: true, logoUrl: true } },
} as const;

const TEAM_SELECT = {
  id: true,
  title: true,
  producer: {
    select: { userId: true, companyName: true, logoUrl: true },
  },
  members: {
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      userId: true,
      permission: true,
      createdAt: true,
      user: { select: PERSON_SELECT },
    },
  },
} satisfies Prisma.ProjectSelect;

export type ProjectTeamRow = Prisma.ProjectGetPayload<{
  select: typeof TEAM_SELECT;
}>;
export type ProjectMemberRow = ProjectTeamRow["members"][number];

const MY_INVITE_INCLUDE = {
  project: {
    select: {
      title: true,
      producer: { select: { companyName: true, logoUrl: true } },
    },
  },
} satisfies Prisma.ProjectInviteInclude;

export type MyProjectInviteRow = Prisma.ProjectInviteGetPayload<{
  include: typeof MY_INVITE_INCLUDE;
}>;

/** What an accepted invite made: the new member and their project. */
export interface AcceptedInvite {
  readonly projectId: string;
  readonly projectTitle: string;
  readonly ownerUserId: string;
}

/** An invite whose email went (or goes) out, with what the email names. */
export interface SentInvite {
  readonly invite: ProjectInvite;
  readonly projectTitle: string;
  /**
   * Whether moderation has passed the title: the project was published at
   * least once and is not taken down. Only then may an email to the
   * address name it.
   */
  readonly titleReviewed: boolean;
  readonly companyName: string;
}

// =============================================================================
// ProjectTeamRepository — UX phase B6, members and invites.
// -----------------------------------------------------------------------------
// Every write that a race could break runs in one transaction behind a row
// lock:
//   - a new invite locks the inviting owner's User row. Team management is
//     the owner's alone, so this serializes every invite to their projects
//     and their daily count; the cap count and the one-pending-per-email
//     check cannot both pass for two requests. The partial unique index
//     (ProjectInvite_projectId_email_pending_key) backs the email rule up.
//   - resend, revoke, accept and decline lock the invite row (FOR UPDATE),
//     so an accept racing a revoke, or two accepts, have exactly one winner
//     and the loser reads the status the winner wrote.
// The cap counts members plus every PENDING invite (expired ones too, until
// they are revoked or replaced), so a resend never needs a cap check.
// =============================================================================
@Injectable()
export class ProjectTeamRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** The project, its owner and its members (oldest first). */
  findTeam(projectId: string): Promise<ProjectTeamRow | null> {
    return this.prisma.project.findFirst({
      where: { id: projectId, deletedAt: null },
      select: TEAM_SELECT,
    });
  }

  /** The owner's invite list: pending (live or expired) and declined. */
  listInvites(projectId: string, limit: number): Promise<ProjectInvite[]> {
    return this.prisma.projectInvite.findMany({
      where: {
        projectId,
        status: {
          in: [ProjectInviteStatuses.Pending, ProjectInviteStatuses.Declined],
        },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit,
    });
  }

  /** A user's sign-in email, its proof and their language. */
  findUser(userId: string): Promise<{
    email: string | null;
    emailVerifiedAt: Date | null;
    locale: string;
    producerProfile: { companyName: string } | null;
  } | null> {
    return this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        email: true,
        emailVerifiedAt: true,
        locale: true,
        producerProfile: { select: { companyName: true } },
      },
    });
  }

  /**
   * The open account holding `email`, if any: its language for the email,
   * and whether an invite can reach it in the app too (a producer who has
   * proven the address). The caller must never reveal what this found.
   */
  findAccountByEmail(email: string): Promise<{
    id: string;
    role: UserRole;
    emailVerifiedAt: Date | null;
    locale: string;
  } | null> {
    return this.prisma.user.findFirst({
      where: { email, deletedAt: null },
      select: { id: true, role: true, emailVerifiedAt: true, locale: true },
    });
  }

  /**
   * Update 5: the address is an account deleted this week (not yet
   * erased), which gets no email until it is restored.
   */
  async isHeldAccountEmail(email: string): Promise<boolean> {
    const row = await this.prisma.user.findFirst({
      where: { email, deletedAt: { not: null }, erasedAt: null },
      select: { id: true },
    });
    return row !== null;
  }

  /**
   * Create an invite under every rule that counts rows (409 member exists,
   * 409 invite exists, 409 team full, 429 daily). An expired PENDING invite
   * for the same email is marked EXPIRED and replaced.
   */
  createInvite(args: {
    projectId: string;
    ownerUserId: string;
    email: string;
    permission: ProjectMemberPermission;
    now: Date;
  }): Promise<SentInvite> {
    const { projectId, ownerUserId, email, permission, now } = args;
    return this.prisma
      .$transaction(async (tx) => {
        await tx.$queryRaw(
          Prisma.sql`SELECT "id" FROM "User" WHERE "id" = ${ownerUserId} FOR NO KEY UPDATE`,
        );
        const project = await tx.project.findFirst({
          where: { id: projectId, deletedAt: null },
          select: {
            ...TITLE_REVIEW_SELECT,
            producer: {
              select: { companyName: true, user: { select: { email: true } } },
            },
          },
        });
        if (!project) throw new NotFoundError("Project not found");

        // Someone who already has access: the owner the owner sees, or a
        // member whose email the owner's team screen already shows.
        if (project.producer.user.email === email) {
          throw memberExists(ProjectPermissions.Owner);
        }
        const member = await tx.projectMember.findFirst({
          where: { projectId, user: { email } },
          select: { permission: true },
        });
        if (member) throw memberExists(member.permission);

        const pending = await tx.projectInvite.findFirst({
          where: {
            projectId,
            email,
            status: ProjectInviteStatuses.Pending,
          },
        });
        if (pending && pending.expiresAt > now) {
          throw inviteExists(pending.id);
        }
        if (pending) {
          // Conditional: a resend that renewed it meanwhile keeps it live.
          const replaced = await tx.projectInvite.updateMany({
            where: {
              id: pending.id,
              status: ProjectInviteStatuses.Pending,
              expiresAt: { lte: now },
            },
            data: { status: ProjectInviteStatuses.Expired },
          });
          if (replaced.count === 0) throw inviteExists(pending.id);
        }

        const [members, invites] = await Promise.all([
          tx.projectMember.count({ where: { projectId } }),
          tx.projectInvite.count({
            where: { projectId, status: ProjectInviteStatuses.Pending },
          }),
        ]);
        if (members + invites >= PROJECT_TEAM_MAX) {
          throw new ProjectTeamFullError(
            "The team is full",
            `A project team can have up to ${PROJECT_TEAM_MAX} people and pending invites. Remove someone or revoke an invite first.`,
            { max: PROJECT_TEAM_MAX },
          );
        }

        const today = await tx.projectInvite.count({
          where: {
            invitedByUserId: ownerUserId,
            createdAt: { gt: new Date(now.getTime() - DAY_MS) },
          },
        });
        if (today >= PROJECT_INVITES_PER_DAY) {
          throw new ProjectInviteSendLimitError(
            "Too many invites today",
            `You can send up to ${PROJECT_INVITES_PER_DAY} team invites a day.`,
            { reason: "DAILY", max: PROJECT_INVITES_PER_DAY },
          );
        }

        const invite = await tx.projectInvite.create({
          data: {
            projectId,
            email,
            permission,
            invitedByUserId: ownerUserId,
            expiresAt: inviteExpiry(now),
            lastSentAt: now,
          },
        });
        return {
          invite,
          projectTitle: project.title,
          titleReviewed: titleReviewed(project),
          companyName: project.producer.companyName,
        };
      })
      .catch((err: unknown) => {
        // Backstop for the pending-per-email rule (the lock makes it rare).
        if (isUniqueViolation(err)) throw inviteExists(null);
        throw err;
      });
  }

  /**
   * Send a PENDING invite again (live or expired): a fresh expiry, one more
   * send. 409 when answered or revoked; 429 within the cooldown or past the
   * per-invite send cap.
   */
  resendInvite(
    projectId: string,
    inviteId: string,
    now: Date,
  ): Promise<SentInvite> {
    return this.prisma.$transaction(async (tx) => {
      const invite = await lockInvite(tx, inviteId);
      if (!invite || invite.projectId !== projectId) {
        throw new NotFoundError("Invite not found");
      }
      if (invite.status !== ProjectInviteStatuses.Pending) {
        throw notPending(invite.status);
      }
      if (invite.sendCount >= PROJECT_INVITE_MAX_SENDS) {
        throw new ProjectInviteSendLimitError(
          "This invite was sent too many times",
          `An invite can be sent up to ${PROJECT_INVITE_MAX_SENDS} times. Revoke it and invite again later.`,
          { reason: "MAX_SENDS", max: PROJECT_INVITE_MAX_SENDS },
        );
      }
      const waitMs =
        invite.lastSentAt.getTime() +
        PROJECT_INVITE_RESEND_COOLDOWN_SECONDS * 1000 -
        now.getTime();
      if (waitMs > 0) {
        throw new ProjectInviteSendLimitError(
          "Sent a moment ago",
          "This invite was just sent. Wait a few minutes before sending it again.",
          { reason: "COOLDOWN", retryAfterSeconds: Math.ceil(waitMs / 1000) },
        );
      }
      const updated = await tx.projectInvite.update({
        where: { id: invite.id },
        data: {
          sendCount: { increment: 1 },
          lastSentAt: now,
          expiresAt: inviteExpiry(now),
        },
        include: {
          project: {
            select: {
              ...TITLE_REVIEW_SELECT,
              producer: { select: { companyName: true } },
            },
          },
        },
      });
      const { project, ...row } = updated;
      return {
        invite: row,
        projectTitle: project.title,
        titleReviewed: titleReviewed(project),
        companyName: project.producer.companyName,
      };
    });
  }

  /** Revoke a PENDING invite (live or expired). Repeating it is a no-op. */
  async revokeInvite(
    projectId: string,
    inviteId: string,
    now: Date,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const invite = await lockInvite(tx, inviteId);
      if (!invite || invite.projectId !== projectId) {
        throw new NotFoundError("Invite not found");
      }
      if (invite.status === ProjectInviteStatuses.Revoked) return;
      if (invite.status !== ProjectInviteStatuses.Pending) {
        throw notPending(invite.status);
      }
      await tx.projectInvite.update({
        where: { id: invite.id },
        data: { status: ProjectInviteStatuses.Revoked, respondedAt: now },
      });
    });
  }

  /** Pending, unexpired invites to `email` on live projects, newest first. */
  listPendingForEmail(email: string, now: Date): Promise<MyProjectInviteRow[]> {
    return this.prisma.projectInvite.findMany({
      where: {
        email,
        status: ProjectInviteStatuses.Pending,
        expiresAt: { gt: now },
        project: { deletedAt: null },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      include: MY_INVITE_INCLUDE,
    });
  }

  /**
   * Accept an invite to `email` as `userId`: the member row and the
   * ACCEPTED invite land together. 404 unless the invite is to `email` on a
   * live project; 409 when not pending (or expired) or when the caller
   * already has access (the invite then stays pending).
   */
  acceptInvite(args: {
    inviteId: string;
    email: string;
    userId: string;
    now: Date;
  }): Promise<AcceptedInvite> {
    const { inviteId, email, userId, now } = args;
    return this.prisma
      .$transaction(async (tx) => {
        const invite = await this.lockOpenInvite(tx, inviteId, email, now);
        const project = await tx.project.findUniqueOrThrow({
          where: { id: invite.projectId },
          select: { title: true, producer: { select: { userId: true } } },
        });
        if (project.producer.userId === userId) {
          throw memberExists(ProjectPermissions.Owner);
        }
        const existing = await tx.projectMember.findUnique({
          where: {
            projectId_userId: { projectId: invite.projectId, userId },
          },
          select: { permission: true },
        });
        if (existing) throw memberExists(existing.permission);
        await tx.projectMember.create({
          data: {
            projectId: invite.projectId,
            userId,
            permission: invite.permission,
            invitedByUserId: invite.invitedByUserId,
          },
        });
        await tx.projectInvite.update({
          where: { id: invite.id },
          data: {
            status: ProjectInviteStatuses.Accepted,
            respondedAt: now,
            acceptedUserId: userId,
          },
        });
        return {
          projectId: invite.projectId,
          projectTitle: project.title,
          ownerUserId: project.producer.userId,
        };
      })
      .catch(async (err: unknown) => {
        // The same person accepting two invites to one project at once: the
        // other accept made them a member; answer with what it gave them.
        if (isUniqueViolation(err)) {
          throw memberExists(await this.permissionVia(inviteId, userId));
        }
        throw err;
      });
  }

  /**
   * The permission `userId` holds on the project of invite `inviteId`, for
   * the PROJECT_MEMBER_EXISTS race answer; the invite's own when the winning
   * membership is already gone again.
   */
  private async permissionVia(
    inviteId: string,
    userId: string,
  ): Promise<ProjectMemberPermission> {
    const invite = await this.prisma.projectInvite.findUniqueOrThrow({
      where: { id: inviteId },
      select: { projectId: true, permission: true },
    });
    const member = await this.prisma.projectMember.findUnique({
      where: {
        projectId_userId: { projectId: invite.projectId, userId },
      },
      select: { permission: true },
    });
    return member?.permission ?? invite.permission;
  }

  /** Decline an invite to `email`. Same matching and refusals as accept. */
  async declineInvite(
    inviteId: string,
    email: string,
    now: Date,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const invite = await this.lockOpenInvite(tx, inviteId, email, now);
      await tx.projectInvite.update({
        where: { id: invite.id },
        data: { status: ProjectInviteStatuses.Declined, respondedAt: now },
      });
    });
  }

  /** Change a member's permission. Null when they are not a member. */
  async updateMemberPermission(
    projectId: string,
    userId: string,
    permission: ProjectMemberPermission,
  ): Promise<ProjectMemberRow | null> {
    const updated = await this.prisma.projectMember.updateMany({
      where: { projectId, userId },
      data: { permission },
    });
    if (updated.count === 0) return null;
    return this.prisma.projectMember.findUnique({
      where: { projectId_userId: { projectId, userId } },
      select: TEAM_SELECT.members.select,
    });
  }

  /**
   * Remove a member, and turn off the client links they made on the project
   * in the same transaction (a link outlives no one's access). False when
   * they were not a member.
   */
  removeMember(projectId: string, userId: string, now: Date): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const removed = await tx.projectMember.deleteMany({
        where: { projectId, userId },
      });
      if (removed.count === 0) return false;
      await tx.clientLink.updateMany({
        where: { projectId, ownerUserId: userId, disabledAt: null },
        data: { disabledAt: now },
      });
      return true;
    });
  }

  /**
   * Take one of the address's invite emails for its current 24-hour window,
   * all inviters together: false once PROJECT_INVITE_EMAILS_PER_ADDRESS_PER_DAY
   * went out. ONE statement counts it, so parallel invites cannot share a
   * slot. Rows whose window has ended are deleted on the way (they read as
   * no row), so the table holds only the last day's hashes.
   */
  async takeInviteEmailSlot(email: string, now: Date): Promise<boolean> {
    const emailHash = createHash("sha256").update(email).digest("hex");
    const cutoff = new Date(now.getTime() - DAY_MS);
    await this.prisma.projectInviteEmailQuota.deleteMany({
      where: { windowStart: { lte: cutoff } },
    });
    const rows = await this.prisma.$queryRaw<Array<{ count: number }>>`
      INSERT INTO "ProjectInviteEmailQuota" ("emailHash", "count", "windowStart")
      VALUES (${emailHash}, 1, ${utc(now)})
      ON CONFLICT ("emailHash") DO UPDATE
      SET "count" = CASE WHEN "ProjectInviteEmailQuota"."windowStart" <= ${utc(cutoff)}
                         THEN 1 ELSE "ProjectInviteEmailQuota"."count" + 1 END,
          "windowStart" = CASE WHEN "ProjectInviteEmailQuota"."windowStart" <= ${utc(cutoff)}
                               THEN ${utc(now)} ELSE "ProjectInviteEmailQuota"."windowStart" END
      RETURNING "count"`;
    return Number(rows[0]?.count) <= PROJECT_INVITE_EMAILS_PER_ADDRESS_PER_DAY;
  }

  /** The invite row locked, then 404 / 409 unless it is open to `email`. */
  private async lockOpenInvite(
    tx: Prisma.TransactionClient,
    inviteId: string,
    email: string,
    now: Date,
  ): Promise<ProjectInvite> {
    const invite = await lockInvite(tx, inviteId);
    // A wrong account, an unknown id and a deleted project answer alike.
    if (!invite || invite.email !== email) {
      throw new NotFoundError("Invite not found");
    }
    const live = await tx.project.count({
      where: { id: invite.projectId, deletedAt: null },
    });
    if (live === 0) throw new NotFoundError("Invite not found");
    if (invite.status !== ProjectInviteStatuses.Pending) {
      throw notPending(invite.status);
    }
    if (invite.expiresAt <= now) {
      throw notPending(ProjectInviteStatuses.Expired);
    }
    return invite;
  }
}

/** Lock one invite row for the rest of the transaction; null if none. */
async function lockInvite(
  tx: Prisma.TransactionClient,
  inviteId: string,
): Promise<ProjectInvite | null> {
  await tx.$queryRaw(
    Prisma.sql`SELECT "id" FROM "ProjectInvite" WHERE "id" = ${inviteId} FOR UPDATE`,
  );
  return tx.projectInvite.findUnique({ where: { id: inviteId } });
}

/** The project columns that say whether moderation passed its title. */
const TITLE_REVIEW_SELECT = {
  title: true,
  firstPublishedAt: true,
  hiddenAt: true,
} as const satisfies Prisma.ProjectSelect;

function titleReviewed(project: {
  firstPublishedAt: Date | null;
  hiddenAt: Date | null;
}): boolean {
  return project.firstPublishedAt !== null && project.hiddenAt === null;
}

/** A JS Date as a UTC `timestamp` (the columns carry no zone). */
function utc(date: Date): Prisma.Sql {
  return Prisma.sql`(${date.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
}

function inviteExpiry(now: Date): Date {
  return new Date(now.getTime() + PROJECT_INVITE_TTL_DAYS * DAY_MS);
}

function notPending(status: ProjectInviteStatus): ProjectInviteNotPendingError {
  return new ProjectInviteNotPendingError(
    "This invite is no longer open",
    "It was answered, revoked or has expired.",
    { status },
  );
}

/** `inviteId` is null only when the unique index refused the insert. */
function inviteExists(inviteId: string | null): ProjectInviteExistsError {
  return new ProjectInviteExistsError(
    "Already invited",
    "This address already has a pending invite. Resend it instead.",
    inviteId === null ? {} : { inviteId },
  );
}

function memberExists(permission: string): ProjectMemberExistsError {
  return new ProjectMemberExistsError(
    "Already on the team",
    "This person already has access to the project.",
    { permission },
  );
}
