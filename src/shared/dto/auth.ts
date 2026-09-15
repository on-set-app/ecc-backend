import { z } from "zod";
import { UserRoleValues } from "../enums";
import { SafeNameField } from "./name";

const EgyptPhone = z
  .string()
  .trim()
  .regex(/^(\+20|0)?1[0125]\d{8}$/, "Invalid Egyptian mobile number");

export const OtpRequestInput = z.object({
  phone: EgyptPhone,
});
export type OtpRequestInput = z.infer<typeof OtpRequestInput>;

// =============================================================================
// Signup identity + consent (ON-SET Phase 3).
// -----------------------------------------------------------------------------
// User rows are created inside POST /auth/otp/verify (upsert by phone), so
// the signup funnel rides that endpoint: when the `signup` block is present
// the service validates the consent versions (before the OTP is consumed),
// records versioned UserConsent rows, and sets fullName — all in the same
// request as account creation. Login sends no block and is byte-identical
// to the pre-Phase-3 contract.
// =============================================================================
export const SignupConsentInput = z.object({
  termsVersion: z.string().trim().min(1).max(40),
  privacyVersion: z.string().trim().min(1).max(40),
  locale: z.enum(["en", "ar"]),
});
export type SignupConsentInput = z.infer<typeof SignupConsentInput>;

export const OtpVerifyInput = z.object({
  phone: EgyptPhone,
  code: z.string().regex(/^\d{6}$/),
  signup: z
    .object({
      fullName: SafeNameField(2, 120),
      consent: SignupConsentInput,
    })
    .optional(),
});
export type OtpVerifyInput = z.infer<typeof OtpVerifyInput>;

// Re-consent / legal-screen accept path (POST /v1/me/consents). At least one
// doc version must be present; each is validated against the known-version
// whitelist server-side.
export const RecordConsentInput = z
  .object({
    termsVersion: z.string().trim().min(1).max(40).optional(),
    privacyVersion: z.string().trim().min(1).max(40).optional(),
    locale: z.enum(["en", "ar"]),
  })
  .refine(
    (v) => v.termsVersion !== undefined || v.privacyVersion !== undefined,
    {
      message: "At least one document version is required",
      path: ["termsVersion"],
    },
  );
export type RecordConsentInput = z.infer<typeof RecordConsentInput>;

export const TokenPair = z.object({
  accessToken: z.string(),
  refreshToken: z.string(),
  expiresIn: z.number().int(),
  user: z.object({
    id: z.string(),
    role: z.enum(UserRoleValues),
    roleConfirmed: z.boolean(),
    locale: z.string(),
  }),
  // Only on POST /auth/otp/verify: true when this call created the account.
  isNewAccount: z.boolean().optional(),
});
export type TokenPair = z.infer<typeof TokenPair>;

export const RefreshInput = z.object({
  refreshToken: z.string().min(1),
});
export type RefreshInput = z.infer<typeof RefreshInput>;

type SelectableRole = Exclude<(typeof UserRoleValues)[number], "ADMIN">;
const SelectableRoleValues = UserRoleValues.filter(
  (r): r is SelectableRole => r !== "ADMIN",
) as [SelectableRole, ...SelectableRole[]];

// Account types confirmable from the Phase 3 welcome screen. KID_TALENT is
// deliberately absent until the Phase 10 guardian flow ships — the input
// boundary is the kid-funnel gate.
const ConfirmableAccountTypeValues = ["ADULT_TALENT", "AGENT_CLIENT"] as const;

export const SetRoleInput = z
  .object({
    role: z.enum(SelectableRoleValues),
    accountType: z.enum(ConfirmableAccountTypeValues).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.accountType === undefined) return;
    const expected = data.role === "TALENT" ? "ADULT_TALENT" : "AGENT_CLIENT";
    if (data.accountType !== expected) {
      ctx.addIssue({
        code: "custom",
        path: ["accountType"],
        message: `accountType ${data.accountType} does not match role ${data.role}`,
      });
    }
  });
export type SetRoleInput = z.infer<typeof SetRoleInput>;
