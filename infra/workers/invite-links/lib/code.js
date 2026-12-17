// Referral code normalisation, docs/referral/CONTRACT.md §1:
// trim, upper-case, drop spaces, "-", "_", and a leading "ONSET" prefix.
//   "onset-7kq4 m2xa" -> "7KQ4M2XA"     "AUC-THEATRE" -> "AUCTHEATRE"
// Same rule as the backend and the app; keep them in step.

const PREFIX = "ONSET";
const SEPARATORS = /[\s\-_]+/g;
// After normalisation a code is letters and digits only. 40 is the API's limit on the raw
// referralCode field, so anything longer can never match and is not worth an API call.
const NORMALISED = /^[A-Z0-9]{1,40}$/;

export function normaliseCode(raw) {
  let code = String(raw ?? "")
    .trim()
    .toUpperCase()
    .replace(SEPARATORS, "");
  if (code.startsWith(PREFIX)) code = code.slice(PREFIX.length);
  return code;
}

/** The normalised code, or null when it cannot be a code (never sent to the API). */
export function parseCode(raw) {
  const code = normaliseCode(raw);
  return NORMALISED.test(code) ? code : null;
}

// A code that can exist: personal codes are 8 symbols, campaign codes 4–24 after
// normalisation (CONTRACT §1). The neutral page (no lookup) shows only these.
const EXISTING_FORMAT = /^[A-Z0-9]{4,24}$/;

/** True when a normalised code has a format the backend can have stored. */
export function looksLikeCode(code) {
  return typeof code === "string" && EXISTING_FORMAT.test(code);
}

export function displayCode(code) {
  return `${PREFIX}-${code}`;
}
