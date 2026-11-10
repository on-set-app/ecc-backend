import { ErrorCodes } from "@shared";

import { AppError } from "../../common/errors/app-error";

/** 409: the project already has CLIENT_LINKS_MAX_ACTIVE_PER_PROJECT active links. */
export class ClientLinkLimitError extends AppError {
  readonly code = ErrorCodes.CLIENT_LINK_LIMIT;
  readonly status = 409;
}

/** 409: more than CLIENT_LINK_MAX_ENTRIES people on one link. */
export class ClientLinkEntryLimitError extends AppError {
  readonly code = ErrorCodes.CLIENT_LINK_ENTRY_LIMIT;
  readonly status = 409;
}

/** 409: the project never went live, or is hidden by moderation. */
export class ClientLinkProjectNotLiveError extends AppError {
  readonly code = ErrorCodes.CLIENT_LINK_PROJECT_NOT_LIVE;
  readonly status = 409;
}

/** 400: applicationIds repeat, are not on the role, or are withdrawn. */
export class ClientLinkApplicationsInvalidError extends AppError {
  readonly code = ErrorCodes.CLIENT_LINK_APPLICATIONS_INVALID;
  readonly status = 400;
}

/** 429 for the per-link hourly picks cap (the throttler has its own 429). */
export class ClientLinkPicksLimitError extends AppError {
  readonly code = ErrorCodes.RATE_LIMITED;
  readonly status = 429;
}

/** 409: the link already took CLIENT_LINK_MAX_SUBMISSIONS picks, ever. */
export class ClientLinkPicksFullError extends AppError {
  readonly code = ErrorCodes.CLIENT_LINK_PICKS_FULL;
  readonly status = 409;
}
