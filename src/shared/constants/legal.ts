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
export const SIGNUP_AGE_CONFIRMATION_VERSIONS: readonly string[] = [
  "2026-12-21",
];

/** A known version for this consent row's kind (legal documents or the tick). */
export function isKnownConsentVersion(doc: string, version: string): boolean {
  return doc === SIGNUP_AGE_CONFIRMATION_DOC
    ? SIGNUP_AGE_CONFIRMATION_VERSIONS.includes(version)
    : isKnownLegalVersion(version);
}
