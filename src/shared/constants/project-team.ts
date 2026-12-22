import {
  ProjectPermissions,
  type ProjectMemberPermission,
  type ProjectPermission,
} from "../enums";

// =============================================================================
// UX phase B6: the project team's permission matrix
// (docs/ux-phase/B6-project-team.md).
// -----------------------------------------------------------------------------
// One table, read by the server (ProjectAccessService) and by the app (to hide
// what a member cannot do). Every guarded producer action on a project names
// one of these. The owner may do everything except leave (an owner is not a
// member); TEAM_LEAVE is a member's own way out.
// =============================================================================

export const ProjectActionValues = [
  // Project, roles and dashboard numbers: read.
  "PROJECT_VIEW",
  // Clear "N new" (the shared per-application seen stamp).
  "APPLICATIONS_MARK_SEEN",
  "PROJECT_EDIT",
  "PROJECT_SUBMIT",
  "PROJECT_CLOSE",
  "PROJECT_DELETE",
  // Add, change, delete, close and reopen roles.
  "ROLE_EDIT",
  "APPLICANT_VIEW",
  "APPLICANT_SHORTLIST",
  // Un-shortlist and reject ("not this time"), single and bulk.
  "APPLICANT_DECIDE",
  "NOTE_VIEW",
  // Add a note and delete one's own.
  "NOTE_WRITE",
  // Delete a teammate's note.
  "NOTE_DELETE_ANY",
  "BOOKING_VIEW",
  "OFFER_SEND",
  // Cancel and complete a booking; the talent's allergies on a booking read.
  "BOOKING_MANAGE",
  // Invite a talent to apply to one of the project's roles.
  "TALENT_INVITE",
  "CLIENT_LINK_MANAGE",
  // Read and write in the project's threads with talent.
  "MESSAGE",
  "TEAM_VIEW",
  // Invite, resend, revoke, change a permission, remove a member.
  "TEAM_MANAGE",
  "TEAM_LEAVE",
] as const;
export type ProjectAction = (typeof ProjectActionValues)[number];

/** Named lookup for the same values (a typo is a compile error). */
export const ProjectActions = Object.fromEntries(
  ProjectActionValues.map((action) => [action, action]),
) as { readonly [A in ProjectAction]: A };

const { Owner, Editor, Reviewer, Viewer } = ProjectPermissions;
const EVERYONE = [Owner, Editor, Reviewer, Viewer] as const;
const RUNS_THE_CASTING = [Owner, Editor] as const;
const REVIEWS = [Owner, Editor, Reviewer] as const;
const OWNER_ONLY = [Owner] as const;
const MEMBERS_ONLY = [Editor, Reviewer, Viewer] as const;

/** Who may take each action. */
export const PROJECT_PERMISSION_MATRIX: {
  readonly [A in ProjectAction]: readonly ProjectPermission[];
} = {
  PROJECT_VIEW: EVERYONE,
  APPLICATIONS_MARK_SEEN: EVERYONE,
  PROJECT_EDIT: RUNS_THE_CASTING,
  PROJECT_SUBMIT: RUNS_THE_CASTING,
  PROJECT_CLOSE: OWNER_ONLY,
  PROJECT_DELETE: OWNER_ONLY,
  ROLE_EDIT: RUNS_THE_CASTING,
  APPLICANT_VIEW: EVERYONE,
  APPLICANT_SHORTLIST: REVIEWS,
  APPLICANT_DECIDE: RUNS_THE_CASTING,
  NOTE_VIEW: EVERYONE,
  NOTE_WRITE: REVIEWS,
  NOTE_DELETE_ANY: OWNER_ONLY,
  BOOKING_VIEW: EVERYONE,
  OFFER_SEND: RUNS_THE_CASTING,
  BOOKING_MANAGE: RUNS_THE_CASTING,
  TALENT_INVITE: RUNS_THE_CASTING,
  CLIENT_LINK_MANAGE: RUNS_THE_CASTING,
  MESSAGE: RUNS_THE_CASTING,
  TEAM_VIEW: EVERYONE,
  TEAM_MANAGE: OWNER_ONLY,
  TEAM_LEAVE: MEMBERS_ONLY,
};

export function projectPermissionAllows(
  permission: ProjectPermission,
  action: ProjectAction,
): boolean {
  return PROJECT_PERMISSION_MATRIX[action].includes(permission);
}

/** The member permissions (no OWNER) that may take `action`. */
export function memberPermissionsAllowed(
  action: ProjectAction,
): ProjectMemberPermission[] {
  return PROJECT_PERMISSION_MATRIX[action].filter(
    (p): p is ProjectMemberPermission => p !== ProjectPermissions.Owner,
  );
}

/**
 * Members plus PENDING invites on one project (409 PROJECT_TEAM_FULL). An
 * expired invite still counts until it is revoked or replaced, so a resend
 * never changes the count.
 */
export const PROJECT_TEAM_MAX = 20;

/** An invite lives this long after its last send. */
export const PROJECT_INVITE_TTL_DAYS = 14;

/** Minimum gap between two sends of one invite (429, reason COOLDOWN). */
export const PROJECT_INVITE_RESEND_COOLDOWN_SECONDS = 600;

/** Sends of one invite, the first included (429, reason MAX_SENDS). */
export const PROJECT_INVITE_MAX_SENDS = 5;

/** New invites one owner may send in a rolling 24 hours (429, reason DAILY). */
export const PROJECT_INVITES_PER_DAY = 30;

/**
 * Invite emails one address may receive in a 24-hour window, from every
 * inviter together. Past it the invite is still made or renewed and the
 * answer is the same; only the email is skipped.
 */
export const PROJECT_INVITE_EMAILS_PER_ADDRESS_PER_DAY = 3;

/** Invites (pending and declined) listed on the owner's team screen. */
export const PROJECT_TEAM_INVITES_LISTED = 50;
