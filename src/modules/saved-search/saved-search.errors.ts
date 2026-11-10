import { ErrorCodes } from "@shared";

import { AppError } from "../../common/errors/app-error";

/**
 * The talent already keeps SAVED_SEARCHES_MAX_PER_TALENT searches. 409: the
 * conflict is with what they already have, and deleting one resolves it.
 */
export class SavedSearchLimitError extends AppError {
  readonly code = ErrorCodes.SAVED_SEARCH_LIMIT;
  readonly status = 409;
}
