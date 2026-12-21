import {
  ErrorCodes,
  type ProjectAction,
  type ProjectPermission,
} from "@shared";

import { AppError } from "../../common/errors/app-error";

// =============================================================================
// UX phase B6: the project team's errors (codes in shared/errors/codes.ts).
// =============================================================================

/** 403: a team member's permission does not allow the action. */
export class ProjectPermissionDeniedError extends AppError {
  readonly code = ErrorCodes.PROJECT_PERMISSION_DENIED;
  readonly status = 403;

  constructor(permission: ProjectPermission, action: ProjectAction) {
    super(
      "Not allowed on this project",
      "Your permission on this project does not allow this.",
      { permission, action },
    );
  }
}

/** 409: members + pending invites would pass PROJECT_TEAM_MAX. */
export class ProjectTeamFullError extends AppError {
  readonly code = ErrorCodes.PROJECT_TEAM_FULL;
  readonly status = 409;
}

/** 409: a live pending invite already exists for this email. */
export class ProjectInviteExistsError extends AppError {
  readonly code = ErrorCodes.PROJECT_INVITE_EXISTS;
  readonly status = 409;
}

/** 409: the email (or the caller accepting) already has access. */
export class ProjectMemberExistsError extends AppError {
  readonly code = ErrorCodes.PROJECT_MEMBER_EXISTS;
  readonly status = 409;
}

/** 409: answered, revoked or expired. params.status. */
export class ProjectInviteNotPendingError extends AppError {
  readonly code = ErrorCodes.PROJECT_INVITE_NOT_PENDING;
  readonly status = 409;
}

/** 429: invite email caps. params.reason DAILY | COOLDOWN | MAX_SENDS. */
export class ProjectInviteSendLimitError extends AppError {
  readonly code = ErrorCodes.PROJECT_INVITE_SEND_LIMIT;
  readonly status = 429;
}
