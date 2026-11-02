import { z } from "zod";

// =============================================================================
// Identity-name field schema (ON-SET Phase 3 review finding).
// -----------------------------------------------------------------------------
// Names render on OTHER users' screens (producer lists, consent/audit
// records), so interior control and invisible-format code points — bidi
// overrides (U+202E, U+2066-2069), zero-width joiners/spaces, etc. — are
// stripped before validation: they enable display-name spoofing. Plain
// Arabic/RTL letters are ordinary Letter-category code points and pass
// untouched. Length bounds apply AFTER stripping, so a name made entirely
// of invisibles fails min().
// =============================================================================

export function SafeNameField(min: number, max: number) {
  return z
    .string()
    .transform((value) => value.replace(/[\p{Cc}\p{Cf}]/gu, ""))
    .pipe(z.string().trim().min(min).max(max));
}

// QA 2026-11-02: display and company names render on other people's
// screens (and in the admin web panel). Markup has no place in a name, so
// anything that looks like a tag is refused rather than escaped downstream.
const HTML_TAG_CHARS = /[<>]/;

export function SafeDisplayNameField(min: number, max: number) {
  return SafeNameField(min, max).refine(
    (value) => !HTML_TAG_CHARS.test(value),
    {
      message: "Names cannot contain < or >",
    },
  );
}
