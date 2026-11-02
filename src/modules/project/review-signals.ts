import type { ScamSignal, ScamSignalKind } from "@shared";

import { CONTACT_REDACTION_MARKER } from "../moderation/moderation.constants";

// =============================================================================
// Advisory scam-language detection for the admin review screen. Casting-scam
// patterns (per Casting Networks / Backstage guidance): asking talent to pay,
// pushing contact off-platform, dropping phone/email into the listing.
// These are REGEXES, not a verdict — they surface an excerpt for a human.
// =============================================================================
const EXCERPT_RADIUS = 30;

// Egyptian mobiles (01x + 8 digits, optional +20/0020) and generic long runs
// of digits with separators. A plain 4-digit year or "1500 EGP" must not match.
const PHONE_PATTERN = /(?:\+?20|0020)?\s?0?1[0125]\d{8}|\+\d[\d\s-]{9,}\d/u;
const EMAIL_PATTERN = /[\w.+-]+@[\w-]+\.[\w.-]+/u;
// QA 2026-11-02: title/description are redacted on write, so a raw phone or
// email never reaches this detector — CONTACT_DETAILS could never fire. The
// redaction marker is the evidence that the producer typed contact details.
const REDACTED_CONTACT_PATTERN = new RegExp(
  CONTACT_REDACTION_MARKER.replace(/[[\]]/g, "\\$&"),
  "u",
);

const PAYMENT_PATTERN = new RegExp(
  [
    // English
    "registration fee",
    "admin(?:istration)? fee",
    "booking fee",
    "processing fee",
    "\\bfees?\\b",
    "deposit",
    "pay(?:ment)? (?:in advance|upfront|before|first|to (?:secure|hold|confirm))",
    "must pay",
    "transfer (?:the )?(?:money|amount|fee)",
    "vodafone cash",
    "instapay",
    "western union",
    // Arabic
    "رسوم",
    "عربون",
    "مقدم",
    "دفع",
    "تحويل",
    "فودافون كاش",
    "انستا ?باي",
    "اشتراك",
  ].join("|"),
  "iu",
);

const MESSAGING_PATTERN = new RegExp(
  [
    "whats ?app",
    "telegram",
    "signal app",
    "imo\\b",
    "viber",
    "واتس ?اب",
    "واتساب",
    "تيلي?جرام",
    "تلجرام",
  ].join("|"),
  "iu",
);

const DETECTORS: ReadonlyArray<{ kind: ScamSignalKind; pattern: RegExp }> = [
  { kind: "PAYMENT_REQUEST", pattern: PAYMENT_PATTERN },
  { kind: "CONTACT_DETAILS", pattern: PHONE_PATTERN },
  { kind: "CONTACT_DETAILS", pattern: EMAIL_PATTERN },
  { kind: "CONTACT_DETAILS", pattern: REDACTED_CONTACT_PATTERN },
  { kind: "OFF_PLATFORM_MESSAGING", pattern: MESSAGING_PATTERN },
];

export interface TextField {
  field: string;
  text: string | null | undefined;
}

/** One flag per (field, kind): the reviewer needs the pointer, not a count. */
export function detectScamLanguage(fields: readonly TextField[]): ScamSignal[] {
  const flags: ScamSignal[] = [];
  for (const { field, text } of fields) {
    if (!text) continue;
    const seenKinds = new Set<ScamSignalKind>();
    for (const { kind, pattern } of DETECTORS) {
      if (seenKinds.has(kind)) continue;
      const match = pattern.exec(text);
      if (!match) continue;
      seenKinds.add(kind);
      flags.push({
        kind,
        field,
        excerpt: excerptAround(text, match.index, match[0].length),
      });
    }
  }
  return flags;
}

function excerptAround(text: string, index: number, length: number): string {
  const start = Math.max(0, index - EXCERPT_RADIUS);
  const end = Math.min(text.length, index + length + EXCERPT_RADIUS);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < text.length ? "…" : "";
  return `${prefix}${text.slice(start, end).replace(/\s+/g, " ").trim()}${suffix}`;
}
