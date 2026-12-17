import {
  REFERRAL_CODE_ALPHABET,
  REFERRAL_CODE_DISPLAY_PREFIX,
  REFERRAL_LINK_BASE,
  REFERRAL_PERSONAL_CODE_LENGTH,
} from "../constants/referral";

// =============================================================================
// Referral code helpers — one normaliser for every door (contract §1).
// The mobile app and the admin panel port these by hand; keep them pure.
// =============================================================================

const SEPARATORS = /[\s\-_]/g;
const STORED_CODE = /^[A-Z0-9]+$/;

/**
 * Trim, upper-case, drop spaces / `-` / `_`, then a leading `ONSET` prefix.
 * `onset-7kq4 m2xa` → `7KQ4M2XA`; `AUC-THEATRE` → `AUCTHEATRE`.
 */
export function normaliseReferralCode(raw: string): string {
  const compact = raw.trim().toUpperCase().replace(SEPARATORS, "");
  return compact.startsWith(REFERRAL_CODE_DISPLAY_PREFIX)
    ? compact.slice(REFERRAL_CODE_DISPLAY_PREFIX.length)
    : compact;
}

/** A normalised code could be stored: non-empty, only A–Z and 0–9. */
export function isWellFormedReferralCode(normalised: string): boolean {
  return STORED_CODE.test(normalised);
}

/** How a code is shown: `ONSET-7KQ4M2XA`, for both kinds. */
export function displayReferralCode(code: string): string {
  return `${REFERRAL_CODE_DISPLAY_PREFIX}-${code}`;
}

/** The invite link that pre-fills the field: `https://on-set.app/i/<code>`. */
export function referralLink(code: string): string {
  return `${REFERRAL_LINK_BASE}${code}`;
}

/**
 * A random code of `length` symbols from REFERRAL_CODE_ALPHABET. `random`
 * returns an unbiased integer in [0, max) — crypto.randomInt on the server.
 */
export function generateReferralCode(
  random: (max: number) => number,
  length: number = REFERRAL_PERSONAL_CODE_LENGTH,
): string {
  let out = "";
  for (let i = 0; i < length; i += 1) {
    out += REFERRAL_CODE_ALPHABET[random(REFERRAL_CODE_ALPHABET.length)];
  }
  return out;
}
