import { ErrorCodes } from "@shared";

import { AppError } from "../../common/errors/app-error";

// =============================================================================
// Project type errors (round 4 set 3, contract §3.2–3.3). Kept with the module
// rather than in the shared domain-errors file.
// =============================================================================

/**
 * A new or renamed type or group clashes with an existing one
 * (params.existingTypeId for a type, params.existingGroupId for a group).
 */
export class ProjectTypeDuplicateError extends AppError {
  readonly code = ErrorCodes.PROJECT_TYPE_DUPLICATE;
  readonly status = 409;
}

/** A reorder list that is not exactly the current children. */
export class ProjectTypeStaleOrderError extends AppError {
  readonly code = ErrorCodes.PROJECT_TYPE_STALE_ORDER;
  readonly status = 409;
}

/**
 * A project names a type key that does not exist, or one that is archived
 * (the type or its group) when it is set (params.typeKey, params.archived).
 */
export class ProjectTypeInvalidError extends AppError {
  readonly code = ErrorCodes.PROJECT_TYPE_INVALID;
  readonly status = 400;

  constructor(typeKey: string, archived: boolean) {
    super(
      "Project type is not available",
      archived
        ? `Project type ${typeKey} is archived; pick another one.`
        : `Project type ${typeKey} does not exist.`,
      { typeKey, archived },
    );
  }
}
