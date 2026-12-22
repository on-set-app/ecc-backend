import { z } from "zod";

// =============================================================================
// Free-text fields that someone else reads (UX phase B8): a support request's
// subject and message, an offer's usage terms.
// -----------------------------------------------------------------------------
// The same idea as SafeNameField (name.ts), for text that may span lines.
// Before the length check, control characters and invisible format
// characters (\p{Cc}, \p{Cf}: bidi overrides and isolates U+202A-202E /
// U+2066-2069, zero-width spaces and joiners, the BOM, soft hyphens) are
// stripped: they spoof what a reader sees and pad a field past its visible
// length. Line breaks survive in multi-line text (CRLF, CR and the Unicode
// line and paragraph separators U+2028/2029 become LF) and tabs become spaces; in single-line text both become a space. Plain Arabic
// and RTL letters are ordinary letters and pass untouched. Then the value is
// trimmed and the bounds apply, so a value made only of invisibles fails min.
// =============================================================================

const LINE_BREAKS = /\r\n?|[\u2028\u2029]/g;
const INVISIBLE_EXCEPT_NEWLINE = /(?!\n)[\p{Cc}\p{Cf}]/gu;
const INVISIBLE = /[\p{Cc}\p{Cf}]/gu;

/** The cleaning SafeTextField applies, before trimming. */
export function stripInvisibleText(
  value: string,
  opts: { multiline: boolean },
): string {
  const lines = value.replace(LINE_BREAKS, "\n").replace(/\t/g, " ");
  if (opts.multiline) return lines.replace(INVISIBLE_EXCEPT_NEWLINE, "");
  return lines.replace(/\n/g, " ").replace(INVISIBLE, "");
}

/** A trimmed string of `min`–`max` visible characters, invisibles stripped. */
export function SafeTextField(
  min: number,
  max: number,
  opts: { multiline: boolean } = { multiline: true },
) {
  return z
    .string()
    .transform((value) => stripInvisibleText(value, opts))
    .pipe(z.string().trim().min(min).max(max));
}
