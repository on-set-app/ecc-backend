import { ErrorCodes } from "@shared";

import { AppError } from "../../../common/errors/app-error";

/**
 * The producer's list already holds SAVED_TALENT_MAX saved talent. 409: the
 * conflict is with what they already have, and unsaving one resolves it.
 */
export class SavedTalentLimitError extends AppError {
  readonly code = ErrorCodes.SAVED_TALENT_LIMIT;
  readonly status = 409;
}
