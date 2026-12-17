import { z } from "zod";
import {
  REFERRAL_CODE_INPUT_MAX_LENGTH,
  REFERRAL_DEVICE_ID_MAX_LENGTH,
} from "../constants/referral";
import { UserRoleValues } from "../enums";
import { SafeNameField } from "./name";
import { EgyptPhone, toAsciiDigits } from "./phone";

// =============================================================================
// Email + one-time code login (2026-11-02).
// -----------------------------------------------------------------------------
// Talents and producers sign in with an emailed 6-digit code; the phone is
// collected in onboarding and not SMS-verified. The address is the account
// key, so it is normalised here, once: every lookup, rate-limit key and
// stored row sees the same trimmed, lower-cased form. Same shape as the
// admin back-office's AdminEmail.
// =============================================================================
export const LOGIN_EMAIL_MAX_LENGTH = 254;

export const LoginEmail = z
  .string()
  .trim()
  .toLowerCase()
  .email()
  .max(LOGIN_EMAIL_MAX_LENGTH);

export const LoginLocale = z.enum(["en", "ar"]);
export type LoginLocale = z.infer<typeof LoginLocale>;

export const OtpRequestInput = z.object({
  email: LoginEmail,
  // Language of the code email for an address with no account yet; an
  // existing account always gets its own saved locale.
  locale: LoginLocale.optional(),
});
export type OtpRequestInput = z.infer<typeof OtpRequestInput>;

// =============================================================================
// Round 4 set 2 (§1.1): email-first sign-up. POST /v1/auth/email/status tells
// the app, before any code is sent, whether the address already has an
// account, so it can offer "Sign in" at once. `exists` is true for a FINISHED
// account (the same definition as ACCOUNT_EXISTS) or an admin; nothing else
// is returned. Anonymous and rate limited per IP and per email; sends no
// email and creates nothing.
// =============================================================================
export const EmailStatusInput = z.object({
  email: LoginEmail,
});
export type EmailStatusInput = z.infer<typeof EmailStatusInput>;

export const EmailStatusResult = z.object({
  exists: z.boolean(),
});
export type EmailStatusResult = z.infer<typeof EmailStatusResult>;

// A code pasted from an Arabic mail client can arrive in Arabic-Indic digits.
const OtpCode = z.preprocess(
  (v) => (typeof v === "string" ? toAsciiDigits(v.trim()) : v),
  z.string().regex(/^\d{6}$/),
);

// =============================================================================
// Signup identity + consent (ON-SET Phase 3).
// -----------------------------------------------------------------------------
// User rows are created inside POST /auth/otp/verify, so the signup funnel
// rides that endpoint: when the `signup` block is present the service
// validates the consent versions (before the code is consumed), records
// versioned UserConsent rows, and sets fullName — all in the same request
// as account creation. An address with no account and no `signup` block
// gets SIGNUP_REQUIRED and the code stays usable, so the app can collect
// name + consent and retry; an account is never created silently.
// =============================================================================
export const SignupConsentInput = z.object({
  termsVersion: z.string().trim().min(1).max(40),
  privacyVersion: z.string().trim().min(1).max(40),
  locale: z.enum(["en", "ar"]),
});
export type SignupConsentInput = z.infer<typeof SignupConsentInput>;

export const OtpVerifyInput = z.object({
  email: LoginEmail,
  code: OtpCode,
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

// PUT /v1/me/phone — the onboarding phone field. Normalised to E.164 by the
// shared Egyptian schema; NOT verified (no SMS), so phoneVerifiedAt stays null.
export const SetPhoneInput = z.object({
  phone: EgyptPhone,
});
export type SetPhoneInput = z.infer<typeof SetPhoneInput>;

export const TokenPair = z.object({
  accessToken: z.string(),
  refreshToken: z.string(),
  expiresIn: z.number().int(),
  user: z.object({
    id: z.string(),
    role: z.enum(UserRoleValues),
    roleConfirmed: z.boolean(),
    locale: z.string(),
    // Round 4: the account's full name, null until the name step (PATCH
    // /v1/me, or the email-code sign-up's signup block) sets it. On every
    // token response, so the app can tell someone who quit before the name
    // step.
    fullName: z.string().nullable(),
  }),
  // True only when this call created the account; false otherwise (a
  // sign-in, a sign-up that became a sign-in, an Apple/Google link, a
  // reset). Sent by POST /auth/otp/verify and, since round 4, by
  // /auth/password/signup, /auth/password/login, /auth/password/reset,
  // /auth/apple and /auth/google. Absent on /auth/role and /auth/refresh.
  // The app decides the name step from user.fullName, not from this.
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
    // Talent referral program (contract §4): the sign-up form's "Referral
    // code" field, normalised server-side, and the app's device id for the
    // self-referral flag. Both ignored for PRODUCER.
    referralCode: z.string().max(REFERRAL_CODE_INPUT_MAX_LENGTH).optional(),
    deviceId: z.string().trim().max(REFERRAL_DEVICE_ID_MAX_LENGTH).optional(),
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

/**
 * PATCH /v1/me — the name step. The password and Apple/Google sign-ups take
 * no name (Apple's first-time name aside), so the app sends it here; the
 * email-code sign-up keeps sending it in otp/verify's signup block.
 */
export const UpdateMeInput = z.object({
  fullName: SafeNameField(2, 120),
});
export type UpdateMeInput = z.infer<typeof UpdateMeInput>;
