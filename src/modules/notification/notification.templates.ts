import type { NotificationType } from "@shared";

import { redactContactDetails } from "../../common/anti-leakage/anti-leakage";

// =============================================================================
// Notification rendering templates.
// -----------------------------------------------------------------------------
// Rendered TWICE: at write time in the recipient's locale (the stored
// fallback, and the push), and again at read time from the row's stored
// params in the reader's CURRENT locale — so switching language re-renders
// the whole feed. Adding a new locale: copy the `en` block to a new key and
// translate in place.
//
// Templates are deliberately short — they appear in a list row at ~16pt,
// so anything past ~80 chars in the body wraps awkwardly on small phones.
//
// Tokens:
//   {role}      role title (e.g. "Lead Actor")
//   {project}   project title (e.g. "Cairo Nights")
//   {producer}  producer company name (e.g. "Mizan Studios")
//   {talent}    talent display name (e.g. "Mario Sobhy")
//   {reason}    optional decline/cancel reason; templates that include it
//               are only used when the reason is present. Contact details
//               are redacted at render time — the reason is free text.
//   {subjectLabel} / {subjectQuoted}
//               derived from the subjectType / subjectTitle params of the
//               moderation family; never passed directly.
// =============================================================================

export type SupportedLocale = "en" | "ar";

interface Template {
  readonly title: string;
  readonly body: string;
  // Optional body variant when a reason is present (BookingDeclined,
  // BookingCancelled). Falls back to `body` when reason is null/empty.
  readonly bodyWithReason?: string;
  // ON-SET Phase 8: optional body variant when the shoot has a street
  // address (SHOOT_TODAY). Falls back to `body`, which names the city — a
  // shoot-day notification that renders "Call time today at ." because a
  // producer left the field blank is worse than one that says "in Cairo".
  readonly bodyWithAddress?: string;
  // ON-SET 2 (T-05): singular variants, used when the {count} token is "1"
  // (SAVED_SEARCH_MATCH). "1 new roles" is the bug these exist to prevent.
  readonly titleOne?: string;
  readonly bodyOne?: string;
}

type TemplatesByLocale = Record<NotificationType, Template>;

const TEMPLATES: Record<SupportedLocale, TemplatesByLocale> = {
  en: {
    APPLICATION_SHORTLISTED: {
      title: "You were shortlisted",
      body: "{producer} shortlisted you for {role} on {project}.",
    },
    APPLICATION_REJECTED: {
      title: "Application update",
      body: "{producer} passed on your application for {role} on {project}.",
    },
    APPLICATION_WITHDRAWN: {
      title: "Application withdrawn",
      body: "{talent} withdrew their application for {role}.",
    },
    BOOKING_ISSUED: {
      title: "New booking offer",
      body: "{producer} offered you {role} on {project}. Accept or decline to confirm.",
    },
    BOOKING_ACCEPTED: {
      title: "Booking accepted",
      body: "{talent} accepted your booking for {role}.",
    },
    BOOKING_DECLINED: {
      title: "Booking declined",
      body: "{talent} declined your booking for {role}.",
      bodyWithReason:
        "{talent} declined your booking for {role}. Reason: {reason}",
    },
    BOOKING_CANCELLED: {
      title: "Booking cancelled",
      body: "{producer} cancelled your booking for {role} on {project}.",
      bodyWithReason:
        "{producer} cancelled your booking for {role} on {project}. Reason: {reason}",
    },
    BOOKING_COMPLETED: {
      title: "Booking complete",
      body: "Your booking for {role} on {project} is now complete.",
    },
    MESSAGE_RECEIVED: {
      title: "New message",
      body: "{talent} sent you a message about {role}.",
    },
    REVIEW_RECEIVED: {
      title: "New review",
      body: "{talent} reviewed your work — tap to read.",
    },
    INVITE_RECEIVED: {
      title: "You're invited to apply",
      body: "{producer} invited you to apply for {role} on {project}.",
    },
    ROLE_MATCHED: {
      title: "New role for you",
      body: "{producer} is casting {role} on {project} — a match for your profile.",
    },
    PROJECT_DATES_CHANGED: {
      title: "Shoot dates changed",
      body: "{producer} moved the shoot for {project} — check the new dates.",
    },
    TAPE_REQUESTED: {
      title: "Self-tape requested",
      body: "{producer} asked for a self-tape for {role} on {project}.",
    },
    TAPE_SUBMITTED: {
      title: "Self-tape received",
      body: "{talent} submitted their self-tape for {role}.",
    },
    TAPE_DECLINED: {
      title: "Self-tape declined",
      body: "{talent} declined the self-tape request for {role}.",
      bodyWithReason:
        "{talent} declined the self-tape request for {role}. Reason: {reason}",
    },
    TAPE_CANCELLED: {
      title: "Self-tape cancelled",
      body: "{producer} cancelled the self-tape request for {role}.",
    },
    // ON-SET Phase 6. No {kind} token: naming the document type on a lock
    // screen tells anyone glancing at the phone that this person submitted
    // a national ID.
    VERIFICATION_APPROVED: {
      title: "Verification approved",
      body: "Your verification was approved. Your account now shows as verified.",
    },
    VERIFICATION_REJECTED: {
      title: "Verification needs another look",
      body: "We could not verify your submission. Open the app to try again.",
      bodyWithReason: "We could not verify your submission. {reason}",
    },
    // ON-SET Phase 7. Fires once per save, when the deadline enters the
    // final 24 hours. Names the role and project because that is what makes
    // it actionable — "a saved call is closing" would send the talent
    // hunting through their drafts. The copy says "24 hours" rather than
    // "today" because an hourly sweep over a rolling window genuinely
    // cannot promise a calendar day.
    SAVED_ROLE_DEADLINE: {
      title: "Closing soon",
      body: "Applications for {role} on {project} close within 24 hours.",
    },
    // --- ON-SET Phase 8: the scheduled family ---------------------------
    // These three are the only notifications nobody asked for at the moment
    // they arrive, so each one earns its place by being immediately useful:
    // a lead time you can still act on, an address you need on the day, and
    // a nudge that names who you worked with.
    SHOOT_REMINDER: {
      title: "Shoot in {days} days",
      body: "{role} on {project} with {producer} starts in {days} days.",
    },
    SHOOT_TODAY: {
      title: "Shoot day",
      body: "{role} on {project} shoots today in {city}.",
      bodyWithAddress: "{role} on {project} shoots today at {address}.",
    },
    RATING_REMINDER: {
      title: "How did it go?",
      body: "Rate {producer} for {role} on {project}.",
    },
    // --- QA 2026-11-02: moderation outcomes -----------------------------
    // Written by the admin modules. CONTENT_* name the subject by a
    // localized noun ({subjectLabel}, derived from subjectType) and its
    // title when it has one; REPORT_RESOLVED goes to the reporter and never
    // names the subject — the reported person must stay anonymous to them
    // and vice versa.
    PROJECT_APPROVED: {
      title: "Your project is live",
      body: "{project} was approved and is now visible to talent.",
    },
    PROJECT_REJECTED: {
      title: "Your project needs changes",
      body: "{project} wasn't approved. Open the app for details.",
      bodyWithReason: "{project} wasn't approved. Reason: {reason}",
    },
    MODERATION_WARNING: {
      title: "A note from moderation",
      body: "We reviewed a report about your account. Please follow the community guidelines.",
      bodyWithReason: "We reviewed a report about your account: {reason}",
    },
    CONTENT_HIDDEN: {
      title: "Content hidden",
      body: "Your {subjectLabel}{subjectQuoted} was hidden after a review. Contact support with any questions.",
    },
    CONTENT_RESTORED: {
      title: "Content restored",
      body: "Your {subjectLabel}{subjectQuoted} is visible again.",
    },
    REPORT_RESOLVED: {
      title: "Your report was reviewed",
      body: "Thanks for reporting. Our team reviewed it and took action where needed.",
    },
    // ON-SET 2 (T-05). One per saved search per sweep, never one per role.
    // {search} is the talent's own name for the search; {count} >= 1.
    SAVED_SEARCH_MATCH: {
      title: "New roles for “{search}”",
      body: "{count} new roles match your saved search.",
      titleOne: "New role for “{search}”",
      bodyOne: "A new role matches your saved search.",
    },
    // ON-SET 2 (R-18). {role} is the link's role title, {count} the number
    // of favourites (0 is a real answer: comments only, or "none of these").
    CLIENT_PICKS_RECEIVED: {
      title: "Your client sent picks",
      body: "Your client sent picks for {role}: {count} favourites.",
      bodyOne: "Your client sent picks for {role}: 1 favourite.",
    },
  },
  // Arabic copy is gender-neutral: an actor's name never drives a gendered
  // verb ("قبل/قبلت" read as a form, not a sentence), and the reader is
  // never addressed with a gendered imperative. Passive and nominal
  // constructions ("تم قبول…", "رسالة جديدة من…") carry the sentence.
  ar: {
    APPLICATION_SHORTLISTED: {
      title: "تم اختيارك للقائمة المختصرة",
      body: "تم اختيارك في القائمة المختصرة لدور {role} في مشروع {project} من {producer}.",
    },
    APPLICATION_REJECTED: {
      title: "تحديث التقديم",
      body: "ماتمش اختيار تقديمك لدور {role} في مشروع {project} من {producer}.",
    },
    APPLICATION_WITHDRAWN: {
      title: "تم سحب التقديم",
      body: "تم سحب تقديم {talent} لدور {role}.",
    },
    BOOKING_ISSUED: {
      title: "عرض حجز جديد",
      body: "عرض من {producer} لدور {role} في مشروع {project}. مستنيين ردك بالقبول أو الرفض.",
    },
    BOOKING_ACCEPTED: {
      title: "تم قبول الحجز",
      body: "تم قبول حجزك لدور {role} من {talent}.",
    },
    BOOKING_DECLINED: {
      title: "تم رفض الحجز",
      body: "تم رفض حجزك لدور {role} من {talent}.",
      bodyWithReason: "تم رفض حجزك لدور {role} من {talent}. السبب: {reason}",
    },
    BOOKING_CANCELLED: {
      title: "تم إلغاء الحجز",
      body: "تم إلغاء حجزك لدور {role} في مشروع {project} من {producer}.",
      bodyWithReason:
        "تم إلغاء حجزك لدور {role} في مشروع {project} من {producer}. السبب: {reason}",
    },
    BOOKING_COMPLETED: {
      title: "انتهى الحجز",
      body: "حجزك لدور {role} في مشروع {project} اكتمل الآن.",
    },
    MESSAGE_RECEIVED: {
      title: "رسالة جديدة",
      body: "رسالة جديدة من {talent} بخصوص دور {role}.",
    },
    REVIEW_RECEIVED: {
      title: "تقييم جديد",
      body: "وصلك تقييم جديد من {talent} — التفاصيل في التطبيق.",
    },
    INVITE_RECEIVED: {
      title: "دعوة للتقديم",
      body: "دعوة من {producer} للتقديم على دور {role} في مشروع {project}.",
    },
    ROLE_MATCHED: {
      title: "دور جديد يناسبك",
      body: "دور {role} في مشروع {project} من {producer} مناسب لملفك.",
    },
    PROJECT_DATES_CHANGED: {
      title: "تغيّرت مواعيد التصوير",
      body: "تم تغيير مواعيد تصوير {project} من {producer} — المواعيد الجديدة في التطبيق.",
    },
    TAPE_REQUESTED: {
      title: "مطلوب سيلف تيب",
      body: "طلب سيلف تيب من {producer} لدور {role} في مشروع {project}.",
    },
    TAPE_SUBMITTED: {
      title: "وصل السيلف تيب",
      body: "وصل السيلف تيب من {talent} لدور {role}.",
    },
    TAPE_DECLINED: {
      title: "تم الاعتذار عن السيلف تيب",
      body: "تم الاعتذار عن طلب السيلف تيب لدور {role} من {talent}.",
      bodyWithReason:
        "تم الاعتذار عن طلب السيلف تيب لدور {role} من {talent}. السبب: {reason}",
    },
    TAPE_CANCELLED: {
      title: "تم إلغاء طلب السيلف تيب",
      body: "تم إلغاء طلب السيلف تيب لدور {role} من {producer}.",
    },
    VERIFICATION_APPROVED: {
      title: "تم توثيق حسابك",
      body: "تمت الموافقة على التوثيق، وحسابك بقى موثّق.",
    },
    VERIFICATION_REJECTED: {
      title: "التوثيق محتاج مراجعة",
      body: "ماقدرناش نأكد التوثيق. المحاولة متاحة تاني من التطبيق.",
      bodyWithReason: "ماقدرناش نأكد التوثيق. {reason}",
    },
    SAVED_ROLE_DEADLINE: {
      title: "التقديم بيقفل قريب",
      body: "التقديم لدور {role} في {project} بيقفل خلال ٢٤ ساعة.",
    },
    // --- ON-SET Phase 8: the scheduled family ---------------------------
    // {days} arrives as a Western numeral from the server. The surrounding
    // Arabic copy is written so the sentence reads correctly either way
    // rather than assuming Eastern-Arabic digits — the existing SAVED_ROLE
    // copy hard-codes ٢٤ because 24 is fixed there; here it is not.
    SHOOT_REMINDER: {
      title: "التصوير بعد {days} يوم",
      body: "دور {role} في {project} مع {producer} بيبدأ بعد {days} يوم.",
    },
    SHOOT_TODAY: {
      title: "النهارده يوم التصوير",
      body: "دور {role} في {project} بيتصور النهارده في {city}.",
      bodyWithAddress: "دور {role} في {project} بيتصور النهارده في {address}.",
    },
    RATING_REMINDER: {
      title: "الشغل كان عامل إيه؟",
      body: "تقييم {producer} على دور {role} في {project} متاح دلوقتي.",
    },
    // --- QA 2026-11-02: moderation outcomes -----------------------------
    PROJECT_APPROVED: {
      title: "مشروعك اتنشر",
      body: "تمت الموافقة على {project} وبقى ظاهر للمواهب.",
    },
    PROJECT_REJECTED: {
      title: "مشروعك محتاج تعديل",
      body: "ماتمتش الموافقة على {project}. التفاصيل في التطبيق.",
      bodyWithReason: "ماتمتش الموافقة على {project}. السبب: {reason}",
    },
    MODERATION_WARNING: {
      title: "تنبيه من فريق المراجعة",
      body: "راجعنا بلاغ عن حسابك. الالتزام بإرشادات المجتمع مطلوب.",
      bodyWithReason: "راجعنا بلاغ عن حسابك: {reason}",
    },
    CONTENT_HIDDEN: {
      title: "تم إخفاء محتوى",
      body: "تم إخفاء {subjectLabel}{subjectQuoted} بعد المراجعة. فريق الدعم موجود لأي استفسار.",
    },
    CONTENT_RESTORED: {
      title: "المحتوى ظاهر تاني",
      body: "تمت إعادة إظهار {subjectLabel}{subjectQuoted}.",
    },
    REPORT_RESOLVED: {
      title: "تمت مراجعة بلاغك",
      body: "شكراً على البلاغ. فريقنا راجعه واتخذ الإجراء المناسب.",
    },
    // The count sits after a colon so the noun never has to agree with it
    // (٣ أدوار / ١١ دور): one sentence reads right for every number.
    SAVED_SEARCH_MATCH: {
      title: "أدوار جديدة لبحث «{search}»",
      body: "الأدوار الجديدة اللي تناسب بحثك: {count}",
      titleOne: "دور جديد لبحث «{search}»",
      bodyOne: "فيه دور جديد يناسب بحثك.",
    },
    // Count after a colon again, so one sentence fits every number.
    CLIENT_PICKS_RECEIVED: {
      title: "العميل بعت اختياراته",
      body: "العميل بعت اختياراته لدور {role}. المفضّلين: {count}",
    },
  },
};

export interface RenderTokens {
  role?: string;
  project?: string;
  producer?: string;
  talent?: string;
  reason?: string;
  // --- ON-SET Phase 8 (scheduled notifications) --------------------------
  /**
   * Lead time on the shoot reminder, as a rendered numeral. A token rather
   * than literal copy so the two locales and SHOOT_REMINDER_LEAD_DAYS can
   * never drift into "we said 2 days and sent it 3 days out".
   */
  days?: string;
  /**
   * The shoot's street address. Only ever passed for SHOOT_TODAY, which
   * fires exclusively to talents holding an ACCEPTED booking — the same
   * audience the address reveal already permits. Empty when the producer
   * never filled one in, and the template degrades to naming the city.
   */
  address?: string;
  /** City, so the shoot-day body has something to say when address is empty. */
  city?: string;
  // --- QA 2026-11-02 (moderation outcomes) --------------------------------
  /**
   * What was hidden or restored, as a ReportSubjectType value
   * (TALENT_PROFILE | PRODUCER_PROFILE | PROJECT | MESSAGE). Rendered as a
   * localized noun, never verbatim.
   */
  subjectType?: string;
  /** Its title or name, when it has one (a message does not). */
  subjectTitle?: string;
  // --- ON-SET 2 (T-05): saved-search alerts ------------------------------
  /** How many roles went live for the search, as a rendered numeral. */
  count?: string;
  /** The talent's own name for the saved search. */
  search?: string;
}

// Possessive nouns for the moderation family's {subjectLabel}. Unknown or
// missing subject types fall back to the generic "content" so a new report
// subject never renders an enum value at a user.
const SUBJECT_LABELS: Record<SupportedLocale, Record<string, string>> = {
  en: {
    TALENT_PROFILE: "profile",
    PRODUCER_PROFILE: "profile",
    PROJECT: "project",
    MESSAGE: "message",
  },
  ar: {
    TALENT_PROFILE: "ملفك",
    PRODUCER_PROFILE: "ملفك",
    PROJECT: "مشروعك",
    MESSAGE: "رسالتك",
  },
};
const SUBJECT_LABEL_FALLBACK: Record<SupportedLocale, string> = {
  en: "content",
  ar: "المحتوى",
};

type DerivedTokens = RenderTokens & {
  subjectLabel?: string;
  subjectQuoted?: string;
};

function deriveTokens(
  locale: SupportedLocale,
  tokens: RenderTokens,
): DerivedTokens {
  const title = tokens.subjectTitle?.trim();
  const quoted = title ? (locale === "ar" ? ` «${title}»` : ` “${title}”`) : "";
  return {
    ...tokens,
    // The reason is the one free-text token a person typed; it reaches a
    // lock screen, so it gets the same contact redaction as chat.
    reason: redactContactDetails(tokens.reason),
    subjectLabel:
      (tokens.subjectType && SUBJECT_LABELS[locale][tokens.subjectType]) ??
      SUBJECT_LABEL_FALLBACK[locale],
    subjectQuoted: quoted,
  };
}

export interface RenderedNotification {
  readonly title: string;
  readonly body: string;
}

function applyTokens(template: string, tokens: DerivedTokens): string {
  // Naive {token} replacement; templates are static so no escaping needed.
  // Missing tokens fall through as empty strings to avoid leaking the
  // literal {token} placeholder if a payload is malformed.
  return template.replace(/\{(\w+)\}/g, (_, key: string) => {
    const value = tokens[key as keyof DerivedTokens];
    return value ?? "";
  });
}

/**
 * Resolve a (type, locale) → ({title, body}) pair, with token substitution.
 * Falls back to the 'en' template when the requested locale is missing
 * (for now, that's no-op since 'en' and 'ar' are both populated).
 */
export function renderNotification(
  type: NotificationType,
  locale: SupportedLocale,
  tokens: RenderTokens,
): RenderedNotification {
  const localeTemplates = TEMPLATES[locale] ?? TEMPLATES.en;
  const tpl = localeTemplates[type];
  const derived = deriveTokens(TEMPLATES[locale] ? locale : "en", tokens);
  // Variant selection is deliberately ordered and mutually exclusive: no
  // template defines both, and a reason is the more specific signal.
  const one = derived.count === "1";
  let body = one && tpl.bodyOne ? tpl.bodyOne : tpl.body;
  if (derived.reason && tpl.bodyWithReason) body = tpl.bodyWithReason;
  else if (derived.address && tpl.bodyWithAddress) body = tpl.bodyWithAddress;
  const title = one && tpl.titleOne ? tpl.titleOne : tpl.title;
  return {
    title: applyTokens(title, derived),
    body: applyTokens(body, derived),
  };
}

/** Narrow an arbitrary string to a supported locale, defaulting to 'en'. */
export function coerceLocale(raw: string | null | undefined): SupportedLocale {
  if (raw === "ar" || raw === "en") return raw;
  return "en";
}

const RENDER_TOKEN_KEYS = [
  "role",
  "project",
  "producer",
  "talent",
  "reason",
  "days",
  "address",
  "city",
  "subjectType",
  "subjectTitle",
  "count",
  "search",
] as const satisfies ReadonlyArray<keyof RenderTokens>;

/**
 * Narrow a stored `params` JSON value back to RenderTokens. Anything that is
 * not an object of strings is ignored key by key; a non-object returns null
 * so the caller falls back to the row's stored title/body.
 */
export function toRenderTokens(raw: unknown): RenderTokens | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const source = raw as Record<string, unknown>;
  const tokens: RenderTokens = {};
  for (const key of RENDER_TOKEN_KEYS) {
    const value = source[key];
    if (typeof value === "string") tokens[key] = value;
  }
  return tokens;
}
