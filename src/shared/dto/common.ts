import { z } from "zod";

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
