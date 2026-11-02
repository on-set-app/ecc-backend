import { ErrorCodes, type ErrorCode } from "@shared";

export type ErrorParams = Record<string, unknown>;

export abstract class AppError extends Error {
  abstract readonly code: ErrorCode;
  abstract readonly status: number;
  readonly title: string;
  readonly params: ErrorParams;

  constructor(title: string, detail?: string, params: ErrorParams = {}) {
    super(detail ?? title);
    this.title = title;
    this.params = params;
    this.name = this.constructor.name;
    Error.captureStackTrace?.(this, this.constructor);
  }
}

export class NotFoundError extends AppError {
  readonly code = ErrorCodes.NOT_FOUND;
  readonly status = 404;
}

export class ForbiddenError extends AppError {
  readonly code = ErrorCodes.FORBIDDEN;
  readonly status = 403;
}

export class UnauthorizedError extends AppError {
  readonly code = ErrorCodes.UNAUTHORIZED;
  readonly status = 401;
}

export class ValidationError extends AppError {
  readonly code = ErrorCodes.VALIDATION_FAILED;
  readonly status = 400;
}

/**
 * A 400 whose code is a specific domain rule rather than the generic
 * VALIDATION_FAILED — raised by the validation pipe for refines built with
 * `addCodedIssue`, and by services re-checking the same rule against merged
 * state.
 */
export class CodedValidationError extends AppError {
  readonly status = 400;

  constructor(
    readonly code: ErrorCode,
    title: string,
    detail?: string,
    params: ErrorParams = {},
  ) {
    super(title, detail, params);
  }
}

export class ConflictError extends AppError {
  readonly code = ErrorCodes.CONFLICT;
  readonly status = 409;
}

export class RateLimitError extends AppError {
  readonly code = ErrorCodes.RATE_LIMITED;
  readonly status = 429;
}

export class InternalError extends AppError {
  readonly code = ErrorCodes.INTERNAL_ERROR;
  readonly status = 500;
}
