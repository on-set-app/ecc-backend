import { z } from "zod";

import { GenderValues, RoleAgeGroupValues } from "../enums";
import { ErrorCodes } from "../errors/codes";
import { EgyptGovernorates } from "../taxonomy/egypt";

import { addCodedIssue } from "./common";
import { actionConsentsInput } from "./consent";
import { SafeDisplayNameField, SafeNameField } from "./name";
import { TALENT_MIN_AGE_YEARS } from "./talent";

// =============================================================================
// UX phase B7: guardian-managed minors (docs/ux-phase/B7-guardian-minors.md).
// -----------------------------------------------------------------------------
// Behind the GUARDIAN_MINORS switch (off by default). A guardian account is an
// adult's own account (role TALENT, account type KID_TALENT, B1 wire value
// GUARDIAN) holding exactly one child profile, made by guardian setup. The
// child profile reaches producers only once the guardian's own ID verification
// is approved, and only producers whose verification is approved.
// =============================================================================

/** GET /v1/public/features: what the app may offer before sign-in. */
export const PublicFeatures = z.object({
  guardianMinors: z.boolean(),
});
export type PublicFeatures = z.infer<typeof PublicFeatures>;

/**
 * A child's date of birth: less than TALENT_MIN_AGE_YEARS ago, and not in the
 * future. The twin of isAdultDob.
 */
export function isChildDob(iso: string, now: Date = new Date()): boolean {
  const dob = new Date(iso);
  if (Number.isNaN(dob.getTime())) return false;
  const cutoff = new Date(now);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - TALENT_MIN_AGE_YEARS);
  return dob > cutoff && dob <= now;
}

/**
 * POST /v1/talents/me/guardian-setup. The guardian's full name, then the
 * child's profile basics, and the guardian consent tick, which is required
 * here (CONSENT_REQUIRED when missing). The child's date of birth, not an
 * age: every age rule is computed from it, and it is set once.
 */
export const GuardianSetupInput = z.object({
  guardianName: SafeNameField(2, 120),
  displayName: SafeDisplayNameField(2, 80),
  dob: z
    .string()
    .datetime()
    .superRefine((iso, ctx) => {
      if (!isChildDob(iso)) {
        addCodedIssue(
          ctx,
          [],
          ErrorCodes.GUARDIAN_CHILD_AGE_INVALID,
          `The child must be under ${TALENT_MIN_AGE_YEARS}, born on or before today`,
        );
      }
    }),
  gender: z.enum(GenderValues),
  governorate: z.enum(EgyptGovernorates),
  consents: z.preprocess(
    (v) => v ?? [],
    actionConsentsInput("GUARDIAN_SETUP").superRefine((items, ctx) => {
      if (!items.some((item) => item.kind === "GUARDIAN_CONSENT")) {
        addCodedIssue(
          ctx,
          [],
          ErrorCodes.CONSENT_REQUIRED,
          "The guardian consent tick (GUARDIAN_CONSENT) is required",
        );
      }
    }),
  ),
});
export type GuardianSetupInput = z.infer<typeof GuardianSetupInput>;

/**
 * `params.reason` on APPLICATION_NOT_ALLOWED and BOOKING_NOT_ALLOWED when the
 * switch is on and the role and the talent are for different ages:
 *   ROLE_FOR_MINORS  the role is for guardian-managed minors; the talent is not one
 *   ROLE_FOR_ADULTS  the role is for adults; the talent is a minor
 */
export const AgeGroupRefusalReasonValues = [
  "ROLE_FOR_MINORS",
  "ROLE_FOR_ADULTS",
] as const;
export type AgeGroupRefusalReason =
  (typeof AgeGroupRefusalReasonValues)[number];

/**
 * `params.reason` on BOOKING_NOT_ALLOWED (403) when, with the switch on, a
 * talent accepts an offer on a KID role and the project's owner is no longer
 * verified (the badge lapsed or was removed after the offer was made).
 * Declining the offer is never refused.
 */
export const OFFER_OWNER_NOT_VERIFIED = "OWNER_NOT_VERIFIED" as const;

/**
 * Roles for guardian-managed minors (ageGroup KID, switch on): an upper age is
 * required and both bounds are under 18. Every other role keeps the adult
 * rule (ROLE_AGE_BELOW_ADULT).
 */
export const KID_ROLE_AGE_MAX = TALENT_MIN_AGE_YEARS - 1;

/** The age field that breaks the KID role rule, or null when it holds. */
export function kidRoleAgeIssue(ages: {
  readonly ageMin: number | null;
  readonly ageMax: number | null;
}): "ageMin" | "ageMax" | null {
  if (ages.ageMax === null || ages.ageMax > KID_ROLE_AGE_MAX) return "ageMax";
  if (ages.ageMin !== null && ages.ageMin > KID_ROLE_AGE_MAX) return "ageMin";
  return null;
}

/**
 * Switch on: the age fields of a role write (POST /projects/:id/roles, PATCH
 * /roles/:id), read apart from the rest of the body so ageGroup may be KID.
 * Shapes as in AddRoleInput / UpdateRoleInput; the age rules for the group
 * are checked against the role as it will be stored.
 */
export const RoleAgeFieldsInput = z
  .object({
    ageGroup: z.enum(RoleAgeGroupValues).nullable().optional(),
    ageMin: z.number().int().min(0).max(120).nullable().optional(),
    ageMax: z.number().int().min(0).max(120).nullable().optional(),
  })
  .superRefine((d, ctx) => {
    if (
      d.ageMin !== undefined &&
      d.ageMin !== null &&
      d.ageMax !== undefined &&
      d.ageMax !== null &&
      d.ageMin > d.ageMax
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["ageMax"],
        message: "ageMax must be on or after ageMin",
      });
    }
  });
export type RoleAgeFieldsInput = z.infer<typeof RoleAgeFieldsInput>;
