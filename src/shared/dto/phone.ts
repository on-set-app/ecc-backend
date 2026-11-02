import { z } from "zod";

// =============================================================================
// Egyptian mobile numbers (QA 2026-11-02).
// -----------------------------------------------------------------------------
// People type numbers the way they read them: `201…`, `+201…`, `00201…`,
// in Arabic-Indic or Persian digits, with spaces or dashes. All of them are
// accepted here and normalised to E.164 (`+201XXXXXXXXX`) at the DTO edge,
// so nothing downstream ever sees another shape. Carrier prefix 10/11/12/15
// (Vodafone, Etisalat, Orange, WE).
// =============================================================================

export const EGYPT_PHONE_INVALID_MESSAGE = "Invalid Egyptian mobile number";

const ARABIC_INDIC_ZERO = 0x0660;
const PERSIAN_ZERO = 0x06f0;

/** Arabic-Indic and Persian digits → ASCII; everything else untouched. */
export function toAsciiDigits(input: string): string {
  return input.replace(/[٠-٩۰-۹]/g, (ch) => {
    const code = ch.charCodeAt(0);
    const base = code >= PERSIAN_ZERO ? PERSIAN_ZERO : ARABIC_INDIC_ZERO;
    return String(code - base);
  });
}

// Optional country prefix (+20, 0020, 20) or trunk 0, then the 10-digit
// national number. Separators are stripped before this runs.
const EGYPT_MOBILE = /^(?:\+20|0020|20|0)?(1[0125]\d{8})$/;

/** E.164 for an Egyptian mobile number in any common shape, else null. */
export function toEgyptE164(raw: string): string | null {
  const compact = toAsciiDigits(raw).replace(/[\s ‎‏-]/g, "");
  const match = EGYPT_MOBILE.exec(compact);
  return match ? `+20${match[1]}` : null;
}

export const EgyptPhone = z.string().transform((raw, ctx) => {
  const e164 = toEgyptE164(raw);
  if (e164 === null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: EGYPT_PHONE_INVALID_MESSAGE,
    });
    return z.NEVER;
  }
  return e164;
});
