import { z } from "zod";
import {
  REFERRAL_CODE_INPUT_MAX_LENGTH,
  REFERRAL_DEVICE_ID_MAX_LENGTH,
} from "../constants/referral";
import {
  AccountPlanValues,
  AccountTypeChoiceValues,
  UserRoleValues,
} from "../enums";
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
  // UX phase B1: the sign-up tick confirming the person is an adult; one of
  // SIGNUP_AGE_CONFIRMATION_VERSIONS. Optional: old builds do not send it.
  ageConfirmationVersion: z.string().trim().min(1).max(40).optional(),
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
    // Round 4: the account's sign-in email as stored (trimmed, lower-cased);
    // null for a phone-only account. On every token response.
    email: z.string().nullable(),
    // UX phase B1: false only for a password sign-up that has not proved its
    // address with the emailed code yet. Always sent; optional for clients
    // that read an older server.
    emailVerified: z.boolean().optional(),
    // UX phase B4: the account's plan and when it last changed (null until
    // the first change). On every mobile token response; optional so older
    // readers and admin token answers (which have none) still parse.
    plan: z.enum(AccountPlanValues).optional(),
    planChangedAt: z.string().nullable().optional(),
    // UX phase B7: true on a guardian account (B1 type GUARDIAN), absent on
    // every other account. A guardian without a profile goes to guardian
    // setup, not to the talent setup.
    guardian: z.literal(true).optional(),
  }),
  // True only when this call created the account; false otherwise (a
  // sign-in, a sign-up that became a sign-in, an Apple/Google link, a
  // reset). Sent by POST /auth/otp/verify and, since round 4, by
  // /auth/password/signup, /auth/password/login, /auth/password/reset,
  // /auth/apple and /auth/google. Absent on /auth/role and /auth/refresh.
  // The app decides the name step from user.fullName, not from this.
  isNewAccount: z.boolean().optional(),
  // Update 5: true when this sign-in brought back an account deleted within
  // the last ACCOUNT_RESTORE_WINDOW_DAYS, so the app can say so. Absent
  // otherwise.
  accountRestored: z.literal(true).optional(),
  // Update 5 (30-day window): true, next to accountRestored, when the
  // account came back after the day-7 release (ACCOUNT_HOLD_RELEASE_DAYS):
  // the account, profile, photos, projects and conversations are back, but
  // the offers it had were cancelled and its open applications withdrawn,
  // and those stay that way. Absent on a full restore.
  accountRestoredPartly: z.literal(true).optional(),
});
export type TokenPair = z.infer<typeof TokenPair>;

// UX phase B1: GET /v1/me answers the same object as TokenPair.user.
export const SessionUser = TokenPair.shape.user;
export type SessionUser = z.infer<typeof SessionUser>;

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

// =============================================================================
// Round 4: email + password, Apple and Google sign-in
// (docs/round-4/AUTH-CONTRACT.md). Every success that signs someone in
// answers the TokenPair above with `isNewAccount`. The email-code doors
// above keep working unchanged.
// =============================================================================

/** The password policy (owner decision b): 8–128 characters, not only spaces. */
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

export type PasswordProblem = "TOO_SHORT" | "TOO_LONG" | "BLANK";

/**
 * Unicode NFKC, applied before the policy check and before hashing or
 * verifying, so the same password typed on two keyboards (composed vs
 * decomposed letters, Arabic presentation forms, full-width digits) is the
 * same password. Nothing else is changed: no trimming, no case folding.
 */
export function normalizePassword(raw: string): string {
  return raw.normalize("NFKC");
}

/**
 * Why a new password breaks the policy, or null. Lengths count characters
 * (code points) of the normalised password, not bytes or UTF-16 units.
 */
export function passwordProblem(raw: string): PasswordProblem | null {
  const password = normalizePassword(raw);
  if (password.trim().length === 0) return "BLANK";
  const length = [...password].length;
  if (length < PASSWORD_MIN_LENGTH) return "TOO_SHORT";
  if (length > PASSWORD_MAX_LENGTH) return "TOO_LONG";
  return null;
}

// The password is any string here; the service checks the policy and answers
// WEAK_PASSWORD (never VALIDATION_FAILED) for a short, long or blank one.
const PasswordField = z.string();

const ReferralCodeField = z.string().max(REFERRAL_CODE_INPUT_MAX_LENGTH);
const DeviceIdField = z.string().trim().max(REFERRAL_DEVICE_ID_MAX_LENGTH);

/**
 * POST /v1/auth/password/signup. With `role` (older app builds) the account
 * is created with its role set; UX phase B1: without it, with no type yet
 * (POST /v1/auth/account-type sets it, and takes the referral code then).
 */
export const PasswordSignupInput = z.object({
  email: LoginEmail,
  password: PasswordField,
  role: z.enum(SelectableRoleValues).optional(),
  // As on POST /auth/role (referral contract §4): required for TALENT while
  // the switch is on, ignored for PRODUCER and when `role` is absent.
  referralCode: ReferralCodeField.optional(),
  deviceId: DeviceIdField.optional(),
  consent: SignupConsentInput,
});
export type PasswordSignupInput = z.infer<typeof PasswordSignupInput>;

/** POST /v1/auth/password/login */
export const PasswordLoginInput = z.object({
  email: LoginEmail,
  password: PasswordField,
});
export type PasswordLoginInput = z.infer<typeof PasswordLoginInput>;

/** POST /v1/auth/password/forgot — 204 whatever the address. */
export const PasswordForgotInput = z.object({
  email: LoginEmail,
  // Language of the email when the address has no saved locale; an existing
  // account always gets its own (as on otp/request).
  locale: LoginLocale.optional(),
});
export type PasswordForgotInput = z.infer<typeof PasswordForgotInput>;

/**
 * POST /v1/auth/password/reset. UX phase B1: the 6-digit code emailed by
 * forgot, with the address it went to. The link shape (`token` from a link
 * emailed before codes replaced links) is still accepted until those links
 * expire.
 */
export const PasswordResetWithCodeInput = z.object({
  email: LoginEmail,
  code: OtpCode,
  newPassword: PasswordField,
});
export type PasswordResetWithCodeInput = z.infer<
  typeof PasswordResetWithCodeInput
>;

export const PasswordResetWithLinkInput = z.object({
  token: z.string().max(1024),
  password: PasswordField,
});
export type PasswordResetWithLinkInput = z.infer<
  typeof PasswordResetWithLinkInput
>;

export const PasswordResetInput = z.union([
  PasswordResetWithCodeInput,
  PasswordResetWithLinkInput,
]);
export type PasswordResetInput = z.infer<typeof PasswordResetInput>;

/**
 * "signin": only an existing account (404 ACCOUNT_NOT_FOUND otherwise).
 * "signup": an existing account signs in (role, referral and consent are
 * then ignored); otherwise consent is required to create one, with its role
 * set when `role` is sent and, UX phase B1, with no type yet when it is not.
 */
export const SocialIntentValues = ["signup", "signin"] as const;
export type SocialIntent = (typeof SocialIntentValues)[number];

// Apple identity tokens and Google ID tokens are ~1 KB; this only bounds input.
const SOCIAL_TOKEN_MAX_LENGTH = 8192;
const RAW_NONCE_MAX_LENGTH = 256;
// Given, middle and family names joined: room for Apple's parts at 120 each.
const APPLE_FULL_NAME_MAX_LENGTH = 400;

const SocialSignupFields = {
  intent: z.enum(SocialIntentValues),
  role: z.enum(SelectableRoleValues).optional(),
  referralCode: ReferralCodeField.optional(),
  deviceId: DeviceIdField.optional(),
  consent: SignupConsentInput.optional(),
};

/** POST /v1/auth/apple */
export const AppleSignInInput = z.object({
  identityToken: z.string().min(1).max(SOCIAL_TOKEN_MAX_LENGTH),
  // The value whose SHA-256 (lowercase hex) the app passed to Apple as the
  // nonce. Required.
  rawNonce: z.string().min(1).max(RAW_NONCE_MAX_LENGTH),
  // Apple sends the name to the app on the very first authorisation only.
  // Either Apple's parts or the name already joined into one string (the
  // app's build 21 sends the string). Both are cleaned the same way, and a
  // name that doesn't pass is dropped, never refused.
  fullName: z
    .union([
      z.string().max(APPLE_FULL_NAME_MAX_LENGTH),
      z.object({
        givenName: z.string().max(120).nullish(),
        familyName: z.string().max(120).nullish(),
      }),
    ])
    .nullish(),
  // Sign in with Apple disconnect: the credential's one-time
  // `authorizationCode`. Optional; send it on every Apple sign-in. With the
  // server's Apple key set, it is exchanged for the token that is revoked
  // when the account is deleted. Never refused: a bad code changes nothing.
  authorizationCode: z.string().min(1).max(SOCIAL_TOKEN_MAX_LENGTH).nullish(),
  ...SocialSignupFields,
});
export type AppleSignInInput = z.infer<typeof AppleSignInInput>;

/** POST /v1/auth/google */
export const GoogleSignInInput = z.object({
  idToken: z.string().min(1).max(SOCIAL_TOKEN_MAX_LENGTH),
  // Optional. When sent, the app passed its SHA-256 (lowercase hex) to
  // Google as the nonce; see the contract for the exact rule.
  rawNonce: z.string().min(1).max(RAW_NONCE_MAX_LENGTH).optional(),
  ...SocialSignupFields,
});
export type GoogleSignInInput = z.infer<typeof GoogleSignInInput>;

// =============================================================================
// UX phase B1: email verification by code and the account type chosen after
// sign-up (docs/ux-phase/B1-sign-in.md).
// =============================================================================

/** POST /v1/auth/email/verify — the code emailed by .../verify/send. */
export const EmailVerifyInput = z.object({
  code: OtpCode,
});
export type EmailVerifyInput = z.infer<typeof EmailVerifyInput>;

export const EmailVerifyResult = z.object({
  emailVerified: z.boolean(),
  // Present only when the proof unlinked an Apple/Google identity the
  // provider had not vouched for: every session of the account then ended
  // (the caller's too), and this is the caller's new one. Replace the
  // stored tokens with it.
  session: TokenPair.optional(),
});
export type EmailVerifyResult = z.infer<typeof EmailVerifyResult>;

/**
 * POST /v1/auth/account-type. `referralCode` and `deviceId` as on
 * POST /auth/role: used for TALENT, ignored otherwise.
 */
export const SetAccountTypeInput = z.object({
  type: z.enum(AccountTypeChoiceValues),
  referralCode: ReferralCodeField.optional(),
  deviceId: DeviceIdField.optional(),
});
export type SetAccountTypeInput = z.infer<typeof SetAccountTypeInput>;

/**
 * PATCH /v1/me — the name step. The password and Apple/Google sign-ups take
 * no name (Apple's first-time name aside), so the app sends it here; the
 * email-code sign-up keeps sending it in otp/verify's signup block.
 */
export const UpdateMeInput = z.object({
  fullName: SafeNameField(2, 120),
});
export type UpdateMeInput = z.infer<typeof UpdateMeInput>;

// =============================================================================
// Update 5: deleting an account (GET/POST /v1/me/deletion,
// POST /v1/me/deletion/code). The owner confirms first; the account is then
// held:
//   day 0   the account is locked and its activity put on hold;
//   day 7   (ACCOUNT_HOLD_RELEASE_DAYS) the hold on its open offers and
//           applications is released: offers cancelled, applications
//           withdrawn, the other side told;
//   day 30  (ACCOUNT_RESTORE_WINDOW_DAYS) the window closes and the erase job
//           removes the account.
// Signing in (or resetting the password) before day 30 brings it back: all
// of it before day 7, all but the released offers and applications after.
// =============================================================================

/** Days a deleted account can be brought back by signing in. */
export const ACCOUNT_RESTORE_WINDOW_DAYS = 30;

/**
 * Days after a deletion when its held offers and applications are released
 * (cancelled and withdrawn), so the other side is not kept waiting for the
 * whole window.
 */
export const ACCOUNT_HOLD_RELEASE_DAYS = 7;

export const AccountDeletionMethodValues = [
  "PASSWORD",
  "APPLE",
  "GOOGLE",
  "EMAIL_CODE",
] as const;
export type AccountDeletionMethod =
  (typeof AccountDeletionMethodValues)[number];

/**
 * GET /v1/me/deletion — how this account can confirm: PASSWORD when it has
 * a password, APPLE / GOOGLE for each one linked, and EMAIL_CODE only for an
 * account with none of those. Always in this order.
 */
export const AccountDeletionMethodsResult = z.object({
  methods: z.array(z.enum(AccountDeletionMethodValues)),
});
export type AccountDeletionMethodsResult = z.infer<
  typeof AccountDeletionMethodsResult
>;

/** POST /v1/me/deletion — the confirmation, by one of the methods above. */
export const DeleteAccountInput = z.discriminatedUnion("method", [
  z.object({ method: z.literal("PASSWORD"), password: PasswordField }),
  // The same token and nonce as POST /auth/apple; it must be this account's
  // Apple ID. rawNonce is required, as there.
  z.object({
    method: z.literal("APPLE"),
    identityToken: z.string().min(1).max(SOCIAL_TOKEN_MAX_LENGTH),
    rawNonce: z.string().min(1).max(RAW_NONCE_MAX_LENGTH),
  }),
  // The same token as POST /auth/google; it must be this account's Google
  // account.
  z.object({
    method: z.literal("GOOGLE"),
    idToken: z.string().min(1).max(SOCIAL_TOKEN_MAX_LENGTH),
    rawNonce: z.string().min(1).max(RAW_NONCE_MAX_LENGTH).optional(),
  }),
  // The code POST /v1/me/deletion/code emailed.
  z.object({ method: z.literal("EMAIL_CODE"), code: OtpCode }),
]);
export type DeleteAccountInput = z.infer<typeof DeleteAccountInput>;

export const DeleteAccountResult = z.object({
  deletedAt: z.string().datetime(),
  // deletedAt + ACCOUNT_RESTORE_WINDOW_DAYS (30): signing in before then
  // brings the account back.
  restorableUntil: z.string().datetime(),
  // deletedAt + ACCOUNT_HOLD_RELEASE_DAYS (7): from then on its open offers
  // are cancelled and its open applications withdrawn, and a restore no
  // longer brings those back. Optional for clients that parse an older
  // server.
  releaseAt: z.string().datetime().optional(),
});
export type DeleteAccountResult = z.infer<typeof DeleteAccountResult>;
