import { z } from "zod";

import {
  BookingAttentionReasons,
  type BookingAttentionReason,
} from "../constants/account-lifecycle";
import { BookingStatusValues, PayStatusValues } from "../enums";

// =============================================================================
// Bookings needing attention (QA 2026-11-02). Rows are written by the
// lifecycle slice when a deleted account leaves an ACCEPTED booking behind;
// the back office lists them and marks each one handled.
// Mirror in ecc-admin via `yarn sync:shared`.
// =============================================================================

// The reason values are owned by the lifecycle slice's constants.
export const BookingAttentionReasonValues = Object.values(
  BookingAttentionReasons,
) as [BookingAttentionReason, ...BookingAttentionReason[]];

export const BookingAttentionStateValues = ["open", "resolved"] as const;
export type BookingAttentionState =
  (typeof BookingAttentionStateValues)[number];

export const ADMIN_BOOKING_ATTENTION_PAGE_SIZE = 20;

export const BookingAttentionListQuery = z.object({
  state: z.enum(BookingAttentionStateValues).default("open"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .default(ADMIN_BOOKING_ATTENTION_PAGE_SIZE),
});
export type BookingAttentionListQuery = z.infer<
  typeof BookingAttentionListQuery
>;

const Party = z.object({
  userId: z.string(),
  name: z.string(),
  phone: z.string().nullable(),
  deletedAt: z.string().datetime().nullable(),
});

export const BookingAttentionRow = z.object({
  id: z.string(),
  reason: z.enum(BookingAttentionReasonValues),
  createdAt: z.string().datetime(),
  resolvedAt: z.string().datetime().nullable(),
  resolvedBy: z
    .object({ userId: z.string(), email: z.string().nullable() })
    .nullable(),
  booking: z.object({
    id: z.string(),
    status: z.enum(BookingStatusValues),
    roleTitle: z.string(),
    projectId: z.string(),
    projectTitle: z.string(),
    shootStart: z.string().datetime().nullable(),
    shootEnd: z.string().datetime().nullable(),
    agreedPayStatus: z.enum(PayStatusValues),
    agreedPayAmountEgp: z.number().int().nullable(),
    talent: Party,
    producer: Party,
  }),
});
export type BookingAttentionRow = z.infer<typeof BookingAttentionRow>;

export const BookingAttentionList = z.object({
  items: z.array(BookingAttentionRow),
  total: z.number().int(),
  page: z.number().int(),
  pageSize: z.number().int(),
});
export type BookingAttentionList = z.infer<typeof BookingAttentionList>;

export const ResolveBookingAttentionInput = z.object({
  /** Internal: what was done (kept in the audit row). */
  note: z.string().trim().max(500).optional(),
});
export type ResolveBookingAttentionInput = z.infer<
  typeof ResolveBookingAttentionInput
>;
