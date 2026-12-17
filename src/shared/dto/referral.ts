import { z } from "zod";

import {
  REFERRAL_ADMIN_LABEL_MAX_LENGTH,
  REFERRAL_ADMIN_MAX_PAGE_SIZE,
  REFERRAL_ADMIN_MAX_USES_MAX,
  REFERRAL_ADMIN_MAX_USES_MIN,
  REFERRAL_ADMIN_PAGE_SIZE,
  REFERRAL_ADMIN_REVOKE_REASON_MAX_LENGTH,
  REFERRAL_ADMIN_SEAT_GRANT_MAX,
  REFERRAL_ADMIN_SEAT_GRANT_MIN,
  REFERRAL_CAMPAIGN_CODE_MAX_LENGTH,
  REFERRAL_CAMPAIGN_CODE_MIN_LENGTH,
  REFERRAL_PAUSED_MESSAGE_MAX_LENGTH,
  ReferralCodeKindValues,
  ReferralCodeStatusValues,
  ReferralInvalidReasonValues,
  ReferralInviteeStatusValues,
} from "../constants/referral";

import { SUSPENSION_REASON_MIN_LENGTH } from "./admin-user";

// =============================================================================
// Talent referral program DTOs (docs/referral/CONTRACT.md §2–§7).
// Field names match the contract byte for byte. Mobile ports the public and
// talent shapes; ecc-admin the /v1/admin/referrals shapes.
// =============================================================================

// --- §2 Settings --------------------------------------------------------------

export const LocalizedMessage = z.object({
  en: z.string().trim().min(1).max(REFERRAL_PAUSED_MESSAGE_MAX_LENGTH),
  ar: z.string().trim().min(1).max(REFERRAL_PAUSED_MESSAGE_MAX_LENGTH),
});
export type LocalizedMessage = z.infer<typeof LocalizedMessage>;

/** `GET /v1/public/signup-config` and `GET /v1/admin/referrals/settings`. */
export const SignupConfig = z.object({
  talentReferralRequired: z.boolean(),
  referralsPaused: z.boolean(),
  referralsPausedMessage: LocalizedMessage.nullable(),
});
export type SignupConfig = z.infer<typeof SignupConfig>;

/** `PUT /v1/admin/referrals/settings` — the same shape, partial allowed. */
export const UpdateSignupConfigInput = SignupConfig.partial().strict();
export type UpdateSignupConfigInput = z.infer<typeof UpdateSignupConfigInput>;

// --- §3 Checking a code -------------------------------------------------------

export const ReferralCheckValid = z.object({
  valid: z.literal(true),
  code: z.string(),
  displayCode: z.string(),
  kind: z.enum(ReferralCodeKindValues),
  inviterFirstName: z.string().nullable(),
  inviterPhotoUrl: z.string().nullable(),
  partnerName: z.string().nullable(),
});
export type ReferralCheckValid = z.infer<typeof ReferralCheckValid>;

export const ReferralCheckInvalid = z.object({
  valid: z.literal(false),
  reason: z.enum(ReferralInvalidReasonValues),
  /** Only with reason PAUSED. */
  pausedMessage: LocalizedMessage.nullable().optional(),
});
export type ReferralCheckInvalid = z.infer<typeof ReferralCheckInvalid>;

/** `GET /v1/referrals/:code`. */
export const ReferralCheckResult = z.discriminatedUnion("valid", [
  ReferralCheckValid,
  ReferralCheckInvalid,
]);
export type ReferralCheckResult = z.infer<typeof ReferralCheckResult>;

// --- §5 The talent's own referrals ------------------------------------------

export const ReferralInvitee = z.object({
  id: z.string(),
  firstName: z.string().nullable(),
  photoUrl: z.string().nullable(),
  joinedAt: z.string().datetime(),
  status: z.enum(ReferralInviteeStatusValues),
});
export type ReferralInvitee = z.infer<typeof ReferralInvitee>;

/** `GET /v1/me/referrals`. */
export const MyReferrals = z.object({
  code: z.string(),
  displayCode: z.string(),
  link: z.string(),
  status: z.enum(ReferralCodeStatusValues),
  seatsTotal: z.number().int(),
  seatsUsed: z.number().int(),
  seatsLeft: z.number().int(),
  seatsCap: z.number().int(),
  qualifiedCount: z.number().int(),
  foundingTalent: z.boolean(),
  invitees: z.array(ReferralInvitee),
});
export type MyReferrals = z.infer<typeof MyReferrals>;

// --- §7 Admin -----------------------------------------------------------------

export const AdminReferralCode = z.object({
  id: z.string(),
  code: z.string(),
  displayCode: z.string(),
  kind: z.enum(ReferralCodeKindValues),
  status: z.enum(ReferralCodeStatusValues),
  label: z.string().nullable(),
  partnerName: z.string().nullable(),
  ownerUserId: z.string().nullable(),
  ownerName: z.string().nullable(),
  maxUses: z.number().int(),
  usesCount: z.number().int(),
  qualifiedCount: z.number().int(),
  flaggedCount: z.number().int(),
  expiresAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type AdminReferralCode = z.infer<typeof AdminReferralCode>;

const adminLimit = z.coerce
  .number()
  .int()
  .min(1)
  .max(REFERRAL_ADMIN_MAX_PAGE_SIZE)
  .default(REFERRAL_ADMIN_PAGE_SIZE);

const optionalTrimmed = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((v) => (v ? v : undefined));

export const AdminReferralCodeListQuery = z.object({
  kind: z.enum(ReferralCodeKindValues).optional(),
  status: z.enum(ReferralCodeStatusValues).optional(),
  /** Matches the code, label, partner name or owner name / email. */
  q: optionalTrimmed(120),
  cursor: optionalTrimmed(500),
  limit: adminLimit,
});
export type AdminReferralCodeListQuery = z.infer<
  typeof AdminReferralCodeListQuery
>;

export const AdminReferralCodeList = z.object({
  items: z.array(AdminReferralCode),
  nextCursor: z.string().nullable(),
});
export type AdminReferralCodeList = z.infer<typeof AdminReferralCodeList>;

/** Raw campaign code as the admin types it: 4–24 of [A-Z0-9-]. */
export const CampaignCodeInput = z
  .string()
  .trim()
  .min(REFERRAL_CAMPAIGN_CODE_MIN_LENGTH)
  .max(REFERRAL_CAMPAIGN_CODE_MAX_LENGTH)
  .regex(/^[A-Za-z0-9-]+$/, "Use letters, digits and - only");

const MaxUses = z
  .number()
  .int()
  .min(REFERRAL_ADMIN_MAX_USES_MIN)
  .max(REFERRAL_ADMIN_MAX_USES_MAX);

const Label = z.string().trim().min(1).max(REFERRAL_ADMIN_LABEL_MAX_LENGTH);
const PartnerName = z.string().trim().max(REFERRAL_ADMIN_LABEL_MAX_LENGTH);

/** `POST /v1/admin/referrals/codes` — creates a CAMPAIGN code. */
export const AdminCreateReferralCodeInput = z.object({
  code: CampaignCodeInput.optional(),
  label: Label,
  partnerName: PartnerName.nullable().optional(),
  maxUses: MaxUses,
  expiresAt: z.string().datetime().nullable().optional(),
});
export type AdminCreateReferralCodeInput = z.infer<
  typeof AdminCreateReferralCodeInput
>;

/** `PATCH /v1/admin/referrals/codes/:id` (personal codes: status, maxUses). */
export const AdminUpdateReferralCodeInput = z
  .object({
    label: Label.optional(),
    partnerName: PartnerName.nullable().optional(),
    maxUses: MaxUses.optional(),
    expiresAt: z.string().datetime().nullable().optional(),
    status: z.enum(ReferralCodeStatusValues).optional(),
  })
  .strict();
export type AdminUpdateReferralCodeInput = z.infer<
  typeof AdminUpdateReferralCodeInput
>;

export const AdminReferralRedemption = z.object({
  id: z.string(),
  userId: z.string(),
  userName: z.string().nullable(),
  email: z.string().nullable(),
  redeemedAt: z.string().datetime(),
  qualifiedAt: z.string().datetime().nullable(),
  flagged: z.boolean(),
  suspended: z.boolean(),
});
export type AdminReferralRedemption = z.infer<typeof AdminReferralRedemption>;

export const AdminReferralRedemptionListQuery = z.object({
  cursor: optionalTrimmed(500),
  limit: adminLimit,
});
export type AdminReferralRedemptionListQuery = z.infer<
  typeof AdminReferralRedemptionListQuery
>;

export const AdminReferralRedemptionList = z.object({
  items: z.array(AdminReferralRedemption),
  nextCursor: z.string().nullable(),
});
export type AdminReferralRedemptionList = z.infer<
  typeof AdminReferralRedemptionList
>;

/** `POST /v1/admin/referrals/codes/:id/revoke`. */
export const AdminRevokeReferralCodeInput = z.object({
  suspendUsers: z.boolean(),
  // Also the suspension reason when suspendUsers: the same minimum.
  reason: z
    .string()
    .trim()
    .min(SUSPENSION_REASON_MIN_LENGTH)
    .max(REFERRAL_ADMIN_REVOKE_REASON_MAX_LENGTH),
});
export type AdminRevokeReferralCodeInput = z.infer<
  typeof AdminRevokeReferralCodeInput
>;

export const AdminRevokeReferralCodeResult = z.object({
  code: AdminReferralCode,
  /** Users suspended by this call (already-suspended ones are skipped). */
  suspended: z.number().int(),
  /**
   * Joiners still to suspend: one call suspends at most
   * REFERRAL_ADMIN_REVOKE_SUSPEND_MAX (oldest first); call revoke again
   * (the code stays REVOKED) to continue.
   */
  remaining: z.number().int(),
});
export type AdminRevokeReferralCodeResult = z.infer<
  typeof AdminRevokeReferralCodeResult
>;

/** `POST /v1/admin/referrals/seat-grants` — exactly one target. */
export const AdminSeatGrantInput = z
  .object({
    userId: z.string().trim().min(1).optional(),
    allTalents: z.boolean().optional(),
    seats: z
      .number()
      .int()
      .min(REFERRAL_ADMIN_SEAT_GRANT_MIN)
      .max(REFERRAL_ADMIN_SEAT_GRANT_MAX),
  })
  .refine((v) => (v.userId !== undefined) !== (v.allTalents === true), {
    path: ["userId"],
    message: "Give exactly one target: userId or allTalents: true",
  });
export type AdminSeatGrantInput = z.infer<typeof AdminSeatGrantInput>;

export const AdminSeatGrantResult = z.object({
  /** Personal codes that got the seats. */
  codesUpdated: z.number().int(),
});
export type AdminSeatGrantResult = z.infer<typeof AdminSeatGrantResult>;

/** `GET /v1/admin/referrals/users/:userId`. */
export const AdminReferralUserView = z.object({
  code: AdminReferralCode.nullable(),
  referredBy: z
    .object({
      userId: z.string().nullable(),
      name: z.string().nullable(),
      codeId: z.string(),
      kind: z.enum(ReferralCodeKindValues),
    })
    .nullable(),
  invitees: z.array(AdminReferralRedemption),
});
export type AdminReferralUserView = z.infer<typeof AdminReferralUserView>;
