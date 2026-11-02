import { z } from "zod";

import type { ErrorCode } from "../errors/codes";

/**
 * QA 2026-11-02: a refine that is really a domain rule ("that date is in
 * the past", "an adult role cannot target 16-year-olds") carries its error
 * code in the issue params. The validation pipe surfaces it as that code
 * (still 400) so clients can show a localised message instead of the raw
 * English one.
 */
export const ISSUE_APP_CODE_PARAM = "appCode";

export function addCodedIssue(
  ctx: z.RefinementCtx,
  path: (string | number)[],
  code: ErrorCode,
  message: string,
): void {
  ctx.addIssue({
    code: z.ZodIssueCode.custom,
    path,
    message,
    params: { [ISSUE_APP_CODE_PARAM]: code },
  });
}

export const CursorQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type CursorQuery = z.infer<typeof CursorQuery>;

export const PageInfo = z.object({
  nextCursor: z.string().nullable(),
  hasNext: z.boolean(),
  limit: z.number().int(),
});
export type PageInfo = z.infer<typeof PageInfo>;

export const ErrorResponse = z.object({
  type: z.string().url(),
  code: z.string(),
  status: z.number(),
  title: z.string(),
  detail: z.string().optional(),
  params: z.record(z.unknown()).optional(),
  requestId: z.string(),
  timestamp: z.string().datetime(),
});
export type ErrorResponse = z.infer<typeof ErrorResponse>;
