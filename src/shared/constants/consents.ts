// =============================================================================
// Stored tick boxes (UX phase B5, docs/ux-phase/B5-consents.md).
// -----------------------------------------------------------------------------
// A tick is stored as one UserConsent row: its kind, the version of the
// wording the app showed, the user, the language and the time, plus the entity
// it was given for. The app keeps the wording (English and Arabic) per kind and
// version; the server only accepts versions listed here.
//
// To change a wording: append a new version to its kind's list (never remove
// one, so older builds can still record what they showed) and ship the new
// text in the app under that version.
//
// To add a kind (sign-up ticks, guardian consent): add the value to
// ConsentTickKindValues (enums) and to the Prisma enum ConsentDoc with a
// migration, list its versions here, and either allow it on an action below
// or record it from its own endpoint.
// =============================================================================

import type { ConsentTickKind } from "../enums";

/** Every version each tick kind has had, oldest first; the last is current. */
export const CONSENT_TICK_VERSIONS: Readonly<
  Record<ConsentTickKind, readonly [string, ...string[]]>
> = {
  SIGNUP_AGE_CONFIRMATION: ["2026-12-21"],
  APPLY_AVAILABLE_FOR_DATES: ["2026-12-21"],
  APPLY_SHARE_PROFILE: ["2026-12-21"],
  PROJECT_LEGITIMATE_CASTING: ["2026-12-21"],
  OFFER_NO_PAYMENTS_OR_CONTRACTS: ["2026-12-21"],
  REPORT_GOOD_FAITH: ["2026-12-21"],
  PLAN_CONFIRMATION: ["2026-12-21"],
  // UX phase B7
  GUARDIAN_CONSENT: ["2026-12-21"],
};

/** The version an app shipping today sends for `kind`. */
export function currentConsentVersion(kind: ConsentTickKind): string {
  const versions = CONSENT_TICK_VERSIONS[kind];
  return versions[versions.length - 1];
}

export function isKnownConsentVersion(
  kind: ConsentTickKind,
  version: string,
): boolean {
  return CONSENT_TICK_VERSIONS[kind].includes(version);
}

/** The actions that take a `consents` list. */
export const ConsentActionValues = [
  "APPLY",
  "PROJECT_SUBMIT",
  "BOOKING_ISSUE",
  "REPORT",
  // UX phase B4: PUT /v1/me/plan.
  "PLAN_CHANGE",
  // UX phase B7: guardian setup, where the tick is required (its input
  // refuses a list without it with CONSENT_REQUIRED).
  "GUARDIAN_SETUP",
] as const;
export type ConsentAction = (typeof ConsentActionValues)[number];

/**
 * Which tick kinds each action accepts. Anything else on that action is
 * refused with CONSENT_KIND_NOT_ALLOWED. On the B5 actions none is required
 * (old builds send none); guardian setup (B7, a new endpoint) requires its own,
 * and UX phase B8's GENERAL report requires REPORT_GOOD_FAITH in its own
 * request schema (dto/report.ts), as no shipped build sends GENERAL.
 */
export const CONSENT_KINDS_BY_ACTION: Readonly<
  Record<ConsentAction, readonly ConsentTickKind[]>
> = {
  APPLY: ["APPLY_AVAILABLE_FOR_DATES", "APPLY_SHARE_PROFILE"],
  PROJECT_SUBMIT: ["PROJECT_LEGITIMATE_CASTING"],
  BOOKING_ISSUE: ["OFFER_NO_PAYMENTS_OR_CONTRACTS"],
  REPORT: ["REPORT_GOOD_FAITH"],
  PLAN_CHANGE: ["PLAN_CONFIRMATION"],
  GUARDIAN_SETUP: ["GUARDIAN_CONSENT"],
};

/** Upper bound on one request's `consents` list (shape check only). */
export const CONSENTS_PER_REQUEST_MAX = 10;
