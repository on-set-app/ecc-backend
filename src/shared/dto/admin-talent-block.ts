import { z } from "zod";

import { BlockReasonValues } from "../taxonomy/block-reasons";

// =============================================================================
// Talent blocks for moderation (round 4 set 3, decision 7) —
// GET /v1/admin/talent-blocks[?producerId=&talentId=&reason=&page=&pageSize=].
// -----------------------------------------------------------------------------
// Admin only. The reason and note a talent gave when blocking a producer are
// shown here, never to the producer. Newest block first. A block made before
// set 3 (or by a set-2 build) has no reason and no note; one made before the
// set-3 migration carries the migration time as createdAt.
// Mirror in ecc-admin via `yarn sync:shared`.
// =============================================================================

export const ADMIN_TALENT_BLOCKS_PAGE_SIZE = 20;
export const ADMIN_TALENT_BLOCKS_PAGE_SIZE_MAX = 100;

export const AdminTalentBlockListQuery = z.object({
  producerId: z.string().trim().min(1).optional(),
  talentId: z.string().trim().min(1).optional(),
  reason: z.enum(BlockReasonValues).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce
    .number()
    .int()
    .min(1)
    .max(ADMIN_TALENT_BLOCKS_PAGE_SIZE_MAX)
    .default(ADMIN_TALENT_BLOCKS_PAGE_SIZE),
});
export type AdminTalentBlockListQuery = z.infer<
  typeof AdminTalentBlockListQuery
>;

export const AdminTalentBlockRow = z.object({
  talent: z.object({
    id: z.string(),
    userId: z.string(),
    displayName: z.string(),
  }),
  producer: z.object({
    id: z.string(),
    userId: z.string(),
    companyName: z.string(),
  }),
  /**
   * Free text on purpose (reasons change over time); null for a block made
   * without one. Label it with blockReasonLabel, which falls back to the
   * raw value.
   */
  reason: z.string().nullable(),
  note: z.string().nullable(),
  createdAt: z.string().datetime(),
  /** Moves when a repeat block sends a reason or a note; a bare repeat leaves it. */
  updatedAt: z.string().datetime(),
});
export type AdminTalentBlockRow = z.infer<typeof AdminTalentBlockRow>;

export const AdminTalentBlockList = z.object({
  items: z.array(AdminTalentBlockRow),
  total: z.number().int(),
  page: z.number().int(),
  pageSize: z.number().int(),
});
export type AdminTalentBlockList = z.infer<typeof AdminTalentBlockList>;
