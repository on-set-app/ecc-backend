import {
  Injectable,
  type PipeTransform,
  type ArgumentMetadata,
} from "@nestjs/common";
import {
  ErrorCodes,
  ISSUE_APP_CODE_PARAM,
  type ErrorCode,
} from "@shared";
import { ZodError, type ZodIssue, type ZodSchema } from "zod";

import { CodedValidationError, ValidationError } from "../errors/app-error";

const KNOWN_CODES: ReadonlySet<string> = new Set(Object.values(ErrorCodes));

/** The domain code a refine attached with `addCodedIssue`, if any. */
function appCodeOf(issue: ZodIssue | undefined): ErrorCode | null {
  if (!issue || issue.code !== "custom") return null;
  const code: unknown = issue.params?.[ISSUE_APP_CODE_PARAM];
  return typeof code === "string" && KNOWN_CODES.has(code)
    ? (code as ErrorCode)
    : null;
}

@Injectable()
export class ZodValidationPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodSchema<T>) {}

  transform(value: unknown, _metadata: ArgumentMetadata): T {
    try {
      return this.schema.parse(value);
    } catch (err) {
      if (err instanceof ZodError) {
        const first = err.issues[0];
        const appCode = appCodeOf(first);
        if (appCode) {
          throw new CodedValidationError(
            appCode,
            "Request validation failed",
            first.message,
            { field: first.path.join("."), issues: err.issues },
          );
        }
        throw new ValidationError(
          "Request validation failed",
          first?.message,
          {
            issues: err.issues,
          },
        );
      }
      throw err;
    }
  }
}
