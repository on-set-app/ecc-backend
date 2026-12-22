import { z } from "zod";

import {
  ProjectInviteStatusValues,
  ProjectMemberPermissionValues,
  ProjectPermissionValues,
} from "../enums";

import { LoginEmail } from "./auth";

// =============================================================================
// UX phase B6: project team (docs/ux-phase/B6-project-team.md).
// -----------------------------------------------------------------------------
//   GET    /v1/projects/:projectId/team
//   POST   /v1/projects/:projectId/team/invites                  owner
//   POST   /v1/projects/:projectId/team/invites/:inviteId/resend owner
//   DELETE /v1/projects/:projectId/team/invites/:inviteId        owner, 204
//   PATCH  /v1/projects/:projectId/team/members/:userId          owner
//   DELETE /v1/projects/:projectId/team/members/:userId          owner; `me` to leave
//   GET    /v1/project-invites/me                                the invitee
//   POST   /v1/project-invites/:inviteId/accept                  the invitee
//   POST   /v1/project-invites/:inviteId/decline                 the invitee, 204
// The permission matrix is shared: constants/project-team.ts.
// =============================================================================

/** params.reason on 429 PROJECT_INVITE_SEND_LIMIT. */
export const ProjectInviteSendLimitReasonValues = [
  "DAILY",
  "COOLDOWN",
  "MAX_SENDS",
] as const;
export type ProjectInviteSendLimitReason =
  (typeof ProjectInviteSendLimitReasonValues)[number];

export const CreateProjectInviteInput = z.object({
  // Trimmed and lower-cased, like every sign-in email.
  email: LoginEmail,
  permission: z.enum(ProjectMemberPermissionValues),
});
export type CreateProjectInviteInput = z.infer<typeof CreateProjectInviteInput>;

export const UpdateProjectMemberInput = z.object({
  permission: z.enum(ProjectMemberPermissionValues),
});
export type UpdateProjectMemberInput = z.infer<typeof UpdateProjectMemberInput>;

/** The owner's view of one invite. */
export const ProjectInviteView = z.object({
  id: z.string(),
  projectId: z.string(),
  email: z.string(),
  permission: z.enum(ProjectMemberPermissionValues),
  // A PENDING row past expiresAt reads EXPIRED.
  status: z.enum(ProjectInviteStatusValues),
  expiresAt: z.string().datetime(),
  lastSentAt: z.string().datetime(),
  sendCount: z.number().int().positive(),
  respondedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type ProjectInviteView = z.infer<typeof ProjectInviteView>;

/**
 * One person on the team. `name` is their producer company name (public on
 * their producer page), never a contact or legal name.
 */
export const ProjectTeamOwnerView = z.object({
  userId: z.string(),
  name: z.string(),
  logoUrl: z.string().nullable(),
  permission: z.literal("OWNER"),
});
export type ProjectTeamOwnerView = z.infer<typeof ProjectTeamOwnerView>;

export const ProjectTeamMemberView = z.object({
  userId: z.string(),
  name: z.string(),
  logoUrl: z.string().nullable(),
  permission: z.enum(ProjectMemberPermissionValues),
  joinedAt: z.string().datetime(),
  // The owner's view only (the owner invited them by it); absent for members.
  email: z.string().optional(),
});
export type ProjectTeamMemberView = z.infer<typeof ProjectTeamMemberView>;

export const ProjectTeamView = z.object({
  projectId: z.string(),
  myPermission: z.enum(ProjectPermissionValues),
  maxTeamSize: z.number().int().positive(),
  owner: ProjectTeamOwnerView,
  // Oldest member first.
  members: z.array(ProjectTeamMemberView),
  // Owner only (null for members): pending (live or expired) and declined
  // invites, newest first, at most PROJECT_TEAM_INVITES_LISTED.
  invites: z.array(ProjectInviteView).nullable(),
});
export type ProjectTeamView = z.infer<typeof ProjectTeamView>;

/** The invitee's view of an invite waiting for them. */
export const MyProjectInviteView = z.object({
  id: z.string(),
  projectId: z.string(),
  projectTitle: z.string(),
  // The project's company.
  ownerName: z.string(),
  ownerLogoUrl: z.string().nullable(),
  permission: z.enum(ProjectMemberPermissionValues),
  invitedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
});
export type MyProjectInviteView = z.infer<typeof MyProjectInviteView>;

export const MyProjectInviteListResult = z.object({
  // False: the caller's email is not verified yet, and items is empty until
  // it is (an invite is only ever shown to the proven owner of the address).
  emailVerified: z.boolean(),
  // Pending and unexpired, newest first.
  items: z.array(MyProjectInviteView),
});
export type MyProjectInviteListResult = z.infer<
  typeof MyProjectInviteListResult
>;
