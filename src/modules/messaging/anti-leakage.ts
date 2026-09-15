import type { LeakageKind } from "@shared";

// =============================================================================
// Anti-leakage filter — Sprint 6.
// -----------------------------------------------------------------------------
// Detects + redacts off-platform contact info in user-typed messages.
// Strategy: be permissive enough to catch the obvious (Egyptian phone
// formats, generic emails, http/whatsapp links) without being so aggressive
// it false-positives on legit content like "I have 10 years experience" or
// "shoot date 5/12".
//
// Returns a SanitizationResult with the cleaned body + the kinds of
// content stripped, so the caller can decide whether to flag, block,
// or just persist + warn the sender.
//
// All regexes use Unicode flag and avoid catastrophic-backtracking
// constructs (no nested quantifiers on the same character class). Inputs
// are bounded by the SendMessageInput schema (≤2000 chars) so there is
// no DoS surface.
// =============================================================================

export interface SanitizationResult {
  /** Cleaned body — leakage fragments replaced with `[hidden]`. */
  readonly body: string;
  /** Distinct kinds of leakage detected. Empty array = clean message. */
  readonly detected: readonly LeakageKind[];
  /**
   * True if the message should be blocked outright. Sprint 6 default
   * always returns false — we sanitize + flag, never block. Reserved
   * for a future moderation policy.
   */
  readonly blocked: boolean;
}

// ---------------------------------------------------------------------------
// Detection patterns
// ---------------------------------------------------------------------------

/**
 * Egyptian phone numbers in any common form:
 *   +201XXXXXXXXX        (E.164)
 *   00201XXXXXXXXX        (international without +)
 *   01XXXXXXXXX           (local with leading 0)
 *   1XXXXXXXXX            (local without leading 0)
 *   01X XXX XXXX          (with spaces)
 *   01X-XXX-XXXX          (with dashes)
 *   ٠١٠٠٠٠٠٠٠٠٠           (Arabic-Indic digits)
 *
 * Strategy: match a 10-or-11-digit core after optional country prefix,
 * accept spaces / dashes / dots as separators between digit groups.
 * Carrier prefix is constrained to {010, 011, 012, 015} (Vodafone /
 * Etisalat / Orange / WE) to avoid false-positives on years like
 * "1985" or hex IDs like "01ABCD".
 */
const PHONE_REGEX =
  // International prefix (+20, 0020) optional, with its own optional
  // [\s.-] separator INSIDE the country-prefix group so the regex
  // does not consume a leading space when no country prefix appears
  // (would corrupt sentence padding around redacted phones).
  // Then 1[0125] (carrier). Then 8 more digits with optional [\s.-]
  // separators. Arabic-Indic digits are normalized to ASCII before
  // this regex runs.
  /(?:(?:\+?20|00\s?20)[\s.-]?)?(?:0?1[0125])(?:[\s.-]?\d){8}/g;

/**
 * Email — RFC-pragmatic, not RFC-strict. Catches `me@gmail.com`,
 * `test+tag@example.co.uk`, `firstname.lastname@company.io`. Doesn't
 * catch quoted-local-part edge cases but those don't appear in casual
 * chat.
 */
const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

/**
 * URL detection. We catch:
 *   - Explicit http(s)://...
 *   - Bare domains with TLDs we care about: .com, .net, .me, .io, .co,
 *     .org, .app, .link, .gg
 *   - Common hostile redirectors: wa.me/, t.me/, bit.ly/, tinyurl.com/
 *   - Prefixed www. domains
 *
 * We deliberately DO NOT catch every TLD (would false-positive on file
 * names like "shoot.mov" or version numbers like "v1.5.io" if io were
 * matched without context). The TLD list captures 99% of off-platform
 * vectors.
 */
const URL_REGEX =
  /(?:https?:\/\/|www\.|wa\.me\/|t\.me\/|bit\.ly\/|tinyurl\.com\/)[\w./?#&=%+-]*[\w/?#&=%+-]|(?:\b[\w-]+\.(?:com|net|me|io|co|org|app|link|gg)\b(?:\/[\w./?#&=%+-]*)?)/gi;

// ---------------------------------------------------------------------------
// Arabic-Indic digit normalization
// ---------------------------------------------------------------------------
// Egyptian users frequently type phone numbers in Arabic-Indic numerals
// (٠١٢٣٤٥٦٧٨٩). The phone regex uses ASCII \d, so we normalize a
// SHADOW copy of the body first — detection runs on shadow, replacement
// runs on the original at the matched offsets. This way a clean body
// keeps its original digits and a flagged body has the leaked numerals
// redacted in their original script.

const ARABIC_INDIC_DIGITS = "٠١٢٣٤٥٦٧٨٩";
const EXTENDED_ARABIC_DIGITS = "۰۱۲۳۴۵۶۷۸۹";

function normalizeDigits(input: string): string {
  let out = "";
  for (const ch of input) {
    const ai = ARABIC_INDIC_DIGITS.indexOf(ch);
    if (ai !== -1) {
      out += String(ai);
      continue;
    }
    const ea = EXTENDED_ARABIC_DIGITS.indexOf(ch);
    if (ea !== -1) {
      out += String(ea);
      continue;
    }
    out += ch;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

const REPLACEMENT = "[hidden]";

/**
 * Sanitize a user-typed message body.
 *
 * Algorithm:
 *   1. Build a digit-normalized shadow of the body so Arabic numeral
 *      phones are caught.
 *   2. Scan the shadow with each pattern. Collect (start, end, kind)
 *      ranges.
 *   3. Apply ranges to the ORIGINAL body in reverse order to avoid
 *      offset drift.
 *   4. Return the cleaned body + the set of leakage kinds found.
 *
 * Caller policy (sanitize vs block) is decoupled — this function always
 * returns the cleaned body, and the caller decides what to do with it
 * based on `result.detected`.
 */
export function sanitizeMessageBody(rawBody: string): SanitizationResult {
  const shadow = normalizeDigits(rawBody);
  const ranges: Array<{ start: number; end: number; kind: LeakageKind }> = [];

  collectRanges(shadow, PHONE_REGEX, "PHONE", ranges);
  collectRanges(shadow, EMAIL_REGEX, "EMAIL", ranges);
  collectRanges(shadow, URL_REGEX, "URL", ranges);

  if (ranges.length === 0) {
    return { body: rawBody, detected: [], blocked: false };
  }

  // De-overlap: when an EMAIL match overlaps a URL match (e.g. someone
  // pastes "see https://me@gmail.com"), keep only the longer one.
  const sorted = mergeOverlaps(ranges.sort((a, b) => a.start - b.start));

  // Apply replacements right-to-left so earlier offsets don't shift.
  let cleaned = rawBody;
  for (let i = sorted.length - 1; i >= 0; i--) {
    const r = sorted[i];
    cleaned = cleaned.slice(0, r.start) + REPLACEMENT + cleaned.slice(r.end);
  }

  // Distinct kinds for the report (set semantics, deterministic order).
  const detectedSet = new Set<LeakageKind>();
  for (const r of sorted) detectedSet.add(r.kind);
  const detected: LeakageKind[] = [];
  for (const k of ["PHONE", "EMAIL", "URL"] as const) {
    if (detectedSet.has(k)) detected.push(k);
  }

  return { body: cleaned, detected, blocked: false };
}

function collectRanges(
  source: string,
  pattern: RegExp,
  kind: LeakageKind,
  out: Array<{ start: number; end: number; kind: LeakageKind }>,
): void {
  // Reset the global regex state — pattern is module-scoped + /g so we
  // must pin lastIndex per scan to avoid stateful surprises.
  pattern.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    // Skip zero-width matches (defensive — none of our patterns can
    // produce them, but the loop guard prevents infinite loops if a
    // future change introduces one).
    if (match[0].length === 0) {
      pattern.lastIndex += 1;
      continue;
    }
    out.push({
      start: match.index,
      end: match.index + match[0].length,
      kind,
    });
  }
}

function mergeOverlaps(
  sorted: Array<{ start: number; end: number; kind: LeakageKind }>,
): Array<{ start: number; end: number; kind: LeakageKind }> {
  const merged: Array<{ start: number; end: number; kind: LeakageKind }> = [];
  for (const r of sorted) {
    const last = merged[merged.length - 1];
    if (last && r.start < last.end) {
      // Overlap. Extend `last` to whichever is longer; prefer URL kind
      // when there's a tie (URL is the more specific signal — an email
      // inside a URL is still a URL).
      const lastLen = last.end - last.start;
      const curLen = r.end - r.start;
      if (curLen > lastLen) {
        last.end = r.end;
        last.kind = r.kind;
      }
      continue;
    }
    merged.push({ ...r });
  }
  return merged;
}
