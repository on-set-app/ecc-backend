// =============================================================================
// Legal document versions (ON-SET Phase 3).
// -----------------------------------------------------------------------------
// ⚠️ The shipped Terms/Privacy copy is the prototype's PLACEHOLDER text
// ("Last updated 27 July 2026 — replace with the final reviewed legal copy
// before launch"). Consent rows stored against these versions honestly record
// consent to draft text. When reviewed legal copy lands: append the new
// version to KNOWN_LEGAL_VERSIONS (keep old entries so in-flight clients can
// still verify), point LEGAL_DOC_VERSIONS at it, and ship the re-consent
// interstitial for existing users.
// =============================================================================

import { ConsentTickKindValues, type ConsentTickKind } from "../enums";
import { CONSENT_TICK_VERSIONS, isKnownConsentVersion } from "./consents";

export const LEGAL_DOC_VERSIONS = {
  TERMS: "2026-07-27-placeholder",
  PRIVACY: "2026-07-27-placeholder",
} as const satisfies Record<"TERMS" | "PRIVACY", string>;

// Every version the API accepts in consent writes. Unknown versions are
// rejected (CONSENT_VERSION_UNKNOWN) so garbage can never be stored as a
// consent record.
export const KNOWN_LEGAL_VERSIONS: readonly string[] = [
  "2026-07-27-placeholder",
];

export function isKnownLegalVersion(version: string): boolean {
  return KNOWN_LEGAL_VERSIONS.includes(version);
}

// UX phase B1: the sign-up tick confirming the person is an adult, stored as
// a UserConsent row of this kind (Prisma ConsentDoc) next to TERMS and
// PRIVACY. Versions name the wording the app shows; an unknown one is
// refused with CONSENT_VERSION_UNKNOWN.
export const SIGNUP_AGE_CONFIRMATION_DOC = "SIGNUP_AGE_CONFIRMATION" as const;
export const SIGNUP_AGE_CONFIRMATION_VERSIONS: readonly string[] =
  CONSENT_TICK_VERSIONS[SIGNUP_AGE_CONFIRMATION_DOC];

/**
 * A known version for this consent row's kind: a tick kind (UX phase B5's
 * CONSENT_TICK_VERSIONS, the sign-up tick included) or a legal document.
 */
export function isKnownConsentDocVersion(
  doc: string,
  version: string,
): boolean {
  return (ConsentTickKindValues as readonly string[]).includes(doc)
    ? isKnownConsentVersion(doc as ConsentTickKind, version)
    : isKnownLegalVersion(version);
}
