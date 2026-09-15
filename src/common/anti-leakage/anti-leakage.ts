import type { LeakageKind } from "@shared";

// =============================================================================
// Anti-leakage filter — Sprint 6, widened to one platform-wide policy in Q1.3
// (2026-09-15).
// -----------------------------------------------------------------------------
// ONE RULE: contact details are hidden until a booking is confirmed. The
// same redaction runs on every text the other party sees before that point —
// chat (until the thread is CONFIRMED), application notes, booking-offer
// notes, project + role titles and descriptions, talent bios, rating
// comments, tape-request decline reasons. `redactContactDetails()` is the
// one-liner for fields; `sanitizeMessageBody()` is the full report chat uses.
//
// Detects + redacts off-platform contact info in user-typed text.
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

/**
 * Social handles: `@nadia.qa`, `@salma_t`. Instagram/TikTok/X handles are
 * 1–30 chars of [A-Za-z0-9_.]. The lookbehind refuses a preceding word
 * character or dot so the `@gmail.com` half of an email is never matched
 * on its own (the email rule owns that range). Reported as URL — a handle
 * is a link to an off-platform profile, and the client enum stays as is.
 */
const HANDLE_REGEX =
  /(?<![\w.@])@[A-Za-z0-9_](?:[A-Za-z0-9_.]{1,29})?(?![\w.@])/g;

/**
 * Spelled-out emails: `nadia at gmail dot com`, `nadia [at] gmail`,
 * `nadia(at)gmail(dot)com`. Two independent rules because people split
 * them across messages: the `at` half is anchored on a known mailbox
 * provider so "look at gmail" style false positives need a provider word
 * *and* a local part; the `dot` half needs a real TLD.
 */
const SPELLED_EMAIL_AT_REGEX =
  /([\w.+-]{2,})\s*([[(]?)\s*at\s*[\])]?\s*(?:gmail|googlemail|yahoo|hotmail|outlook|live|icloud|protonmail|proton|yandex|aol)\b((?:\s*[[(]?\s*dot\s*[\])]?\s*[a-z]{2,}){0,2})/gi;
/**
 * "look at Gmail later" is prose, "nadia at gmail" is an address. When the
 * "at" is bare and no "dot com" follows, a local part that is an ordinary
 * English word is not treated as a mailbox.
 */
const SPELLED_EMAIL_STOP_WORDS: ReadonlySet<string> = new Set([
  "look",
  "looks",
  "looked",
  "looking",
  "meet",
  "see",
  "me",
  "you",
  "we",
  "they",
  "be",
  "am",
  "is",
  "are",
  "was",
  "were",
  "work",
  "works",
  "working",
  "worked",
  "stay",
  "staying",
  "arrive",
  "arriving",
  "here",
  "there",
  "now",
  "still",
  "back",
  "up",
  "out",
  "it",
  "job",
  "jobs",
  "not",
  "and",
  "or",
  "but",
  "the",
  "this",
  "that",
  "in",
  "on",
  "to",
  "of",
  "for",
  "with",
  "from",
  "find",
  "found",
  "check",
  "reach",
  "mail",
  "email",
]);
const SPELLED_EMAIL_DOT_REGEX =
  /\b(?:gmail|googlemail|yahoo|hotmail|outlook|live|icloud|protonmail|proton|yandex|aol)\s*[[(]?\s*dot\s*[\])]?\s*(?:com|net|org|me|io|co|eg|uk)\b(?:\s*[[(]?\s*dot\s*[\])]?\s*[a-z]{2,})?/gi;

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
  collectSpelledEmailAt(shadow, ranges);
  collectRanges(shadow, SPELLED_EMAIL_DOT_REGEX, "EMAIL", ranges);
  collectRanges(shadow, URL_REGEX, "URL", ranges);
  collectRanges(shadow, HANDLE_REGEX, "URL", ranges);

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

/**
 * Field-level helper for notes, descriptions and bios: same redaction as
 * chat, nullability preserved, no report. Callers that need the detected
 * kinds use `sanitizeMessageBody` directly.
 */
export function redactContactDetails<T extends string | null | undefined>(
  text: T,
): T {
  if (text === null || text === undefined) return text;
  return sanitizeMessageBody(text).body as T;
}

function collectSpelledEmailAt(
  source: string,
  out: Array<{ start: number; end: number; kind: LeakageKind }>,
): void {
  SPELLED_EMAIL_AT_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SPELLED_EMAIL_AT_REGEX.exec(source)) !== null) {
    const [whole, localPart, bracket, dotHalf] = match;
    if (whole.length === 0) {
      SPELLED_EMAIL_AT_REGEX.lastIndex += 1;
      continue;
    }
    const bareProse =
      bracket === "" &&
      dotHalf === "" &&
      SPELLED_EMAIL_STOP_WORDS.has(localPart.toLowerCase());
    if (bareProse) continue;
    out.push({
      start: match.index,
      end: match.index + whole.length,
      kind: "EMAIL",
    });
  }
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
