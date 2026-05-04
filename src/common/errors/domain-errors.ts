import { ErrorCodes } from '@shared';

import { AppError } from './app-error';

export class OtpInvalidError extends AppError {
  readonly code = ErrorCodes.OTP_INVALID;
  readonly status = 400;
}

export class OtpExpiredError extends AppError {
  readonly code = ErrorCodes.OTP_EXPIRED;
  readonly status = 400;
}

export class OtpTooManyAttemptsError extends AppError {
  readonly code = ErrorCodes.OTP_TOO_MANY_ATTEMPTS;
  readonly status = 429;
}

export class RefreshTokenInvalidError extends AppError {
  readonly code = ErrorCodes.REFRESH_TOKEN_INVALID;
  readonly status = 401;
}

export class RefreshTokenReusedError extends AppError {
  readonly code = ErrorCodes.REFRESH_TOKEN_REUSED;
  readonly status = 401;
}

export class ProfileLockedRoleSwitchError extends AppError {
  readonly code = ErrorCodes.PROFILE_LOCKED_ROLE_SWITCH;
  readonly status = 409;
}

export class CompletenessTooLowError extends AppError {
  readonly code = ErrorCodes.TALENT_COMPLETENESS_TOO_LOW;
  readonly status = 403;
}

export class TalentProfileExistsError extends AppError {
  readonly code = ErrorCodes.TALENT_PROFILE_EXISTS;
  readonly status = 409;
}

export class MinorConsentRequiredError extends AppError {
  readonly code = ErrorCodes.TALENT_MINOR_CONSENT_REQUIRED;
  readonly status = 403;
}

export class ProducerNotApprovedForSearchError extends AppError {
  readonly code = ErrorCodes.PRODUCER_NOT_APPROVED_FOR_SEARCH;
  readonly status = 403;
}

export class ProducerProfileExistsError extends AppError {
  readonly code = ErrorCodes.PRODUCER_PROFILE_EXISTS;
  readonly status = 409;
}

export class MediaLimitReachedError extends AppError {
  readonly code = ErrorCodes.MEDIA_LIMIT_REACHED;
  readonly status = 409;
}

export class MediaNotOwnedError extends AppError {
  readonly code = ErrorCodes.MEDIA_NOT_OWNED;
  readonly status = 403;
}

export class MediaContentTypeUnsupportedError extends AppError {
  readonly code = ErrorCodes.MEDIA_CONTENT_TYPE_UNSUPPORTED;
  readonly status = 415;
}

export class MediaTooLargeError extends AppError {
  readonly code = ErrorCodes.MEDIA_TOO_LARGE;
  readonly status = 413;
}

export class MediaUploadMismatchError extends AppError {
  readonly code = ErrorCodes.MEDIA_UPLOAD_MISMATCH;
  readonly status = 409;
}

export class VerificationPendingExistsError extends AppError {
  readonly code = ErrorCodes.VERIFICATION_PENDING_EXISTS;
  readonly status = 409;
}

export class VerificationNotPendingError extends AppError {
  readonly code = ErrorCodes.VERIFICATION_NOT_PENDING;
  readonly status = 409;
}

// =============================================================================
// Project / Role lifecycle errors (Phase 2)
// =============================================================================

/** PATCH attempted on a project in a status that doesn't allow edits. */
export class ProjectNotEditableError extends AppError {
  readonly code = ErrorCodes.PROJECT_NOT_EDITABLE;
  readonly status = 409;
}

/** Submit / approve / reject called on the wrong status. */
export class ProjectInvalidTransitionError extends AppError {
  readonly code = ErrorCodes.PROJECT_INVALID_TRANSITION;
  readonly status = 409;
}

/** Submit attempted on a project with no roles attached. */
export class ProjectRequiresRoleError extends AppError {
  readonly code = ErrorCodes.PROJECT_REQUIRES_ROLE;
  readonly status = 409;
}

/** Non-owner GET on a project that's not yet PUBLISHED. */
export class ProjectNotVisibleError extends AppError {
  readonly code = ErrorCodes.PROJECT_NOT_VISIBLE;
  readonly status = 403;
}

/** Submit attempted by a producer whose verification hasn't been approved. */
export class ProducerNotVerifiedError extends AppError {
  readonly code = ErrorCodes.PRODUCER_NOT_VERIFIED;
  readonly status = 403;
}

/** Action attempted by a user without a producer profile. */
export class ProducerProfileRequiredError extends AppError {
  readonly code = ErrorCodes.PRODUCER_PROFILE_REQUIRED;
  readonly status = 403;
}

/** PATCH role on a frozen (PUBLISHED) project — only closedAt is allowed. */
export class RoleNotEditableError extends AppError {
  readonly code = ErrorCodes.ROLE_NOT_EDITABLE;
  readonly status = 409;
}

/** DELETE role outside DRAFT — must use close-role instead. */
export class RoleNotDeletableError extends AppError {
  readonly code = ErrorCodes.ROLE_NOT_DELETABLE;
  readonly status = 409;
}

/** Close-role on an already-closed role. */
export class RoleAlreadyClosedError extends AppError {
  readonly code = ErrorCodes.ROLE_ALREADY_CLOSED;
  readonly status = 409;
}
