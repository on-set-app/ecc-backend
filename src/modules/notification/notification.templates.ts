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
  // (SAVED_SEARCH_MATCH) or the {days} token is "1"
  // (PRODUCER_VERIFICATION_EXPIRING). "1 new roles" is the bug these exist
  // to prevent.
  readonly titleOne?: string;
  readonly bodyOne?: string;
  // Round 4 set 2: title and body when the {incomplete} token is set — a
  // producer document was approved but the business verification still
  // waits on others (VERIFICATION_APPROVED). "Your account now shows as
  // verified" would be untrue then. Neither names the document: these reach
  // a lock screen too.
  readonly titleIncomplete?: string;
  readonly bodyIncomplete?: string;
  // ... and when {renewal} is set too: the producer is already verified and
  // the document is toward the next cycle, so "shows as verified once…"
  // would be wrong; the copy talks about the renewal instead.
  readonly titleRenewal?: string;
  readonly bodyRenewal?: string;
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
      titleIncomplete: "Verification partly approved",
      bodyIncomplete:
        "One part of your verification was approved. Your account shows as verified once everything required is approved.",
      titleRenewal: "Renewal document approved",
      bodyRenewal:
        "One of your renewal documents was approved. Your verification renews once everything required is approved.",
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
    // Round 4 set 2: the producer's business verification lapses 12 months
    // after approval. {days} is the whole days left (30 or 7 normally).
    // Neither names a document — same lock-screen rule as VERIFICATION_*.
    PRODUCER_VERIFICATION_EXPIRING: {
      title: "Verification expires soon",
      body: "Your business verification expires in {days} days. Renew it to keep publishing new projects.",
      bodyOne:
        "Your business verification expires within a day. Renew it to keep publishing new projects.",
    },
    PRODUCER_VERIFICATION_EXPIRED: {
      title: "Verification expired",
      body: "Your business verification has expired. Live projects stay up; renew it to publish new ones.",
    },
    // Talent referral program: an invitee's ID check was approved and the
    // inviter got a seat back. {seatsLeft} is the seats now free. Never names
    // the invitee — it reaches a lock screen.
    REFERRAL_SEAT_EARNED: {
      title: "You earned an invite",
      body: "A friend you invited got verified. You have {seatsLeft} invites left.",
      bodyOne: "A friend you invited got verified. You have 1 invite left.",
    },
    // Round 4 set 3: sent when a talent's block withdrew or declined
    // something on the project. Neutral on purpose: it never says "blocked"
    // and never gives a reason.
    TALENT_UNAVAILABLE: {
      title: "Availability update",
      body: "{talent} is no longer available for {project}.",
    },
    // Round 4 simplification 02: a talent's block cancelled the booking.
    // Neutral like TALENT_UNAVAILABLE: says it was cancelled, never why.
    PRODUCER_BOOKING_CANCELLED: {
      title: "Booking cancelled",
      body: "Your booking of {talent} for {role} on {project} was cancelled.",
    },
  },
  // Arabic copy is gender-neutral: an actor's name never drives a gendered
  // verb ("قبل/قبلت" read as a form, not a sentence), and the reader is
  // never addressed with a gendered imperative. Passive and nominal
  // constructions ("تم قبول…", "رسالة جديدة من…") carry the sentence.
  ar: {
    APPLICATION_SHORTLISTED: {
      title: "إنت في قائمة الترشيحات",
      body: "بقيت ضمن اختيارات {producer} في قائمة الترشيحات لدور {role} في {project}.",
    },
    APPLICATION_REJECTED: {
      title: "بخصوص طلبك",
      body: "ما وقعش عليك اختيار {producer} لدور {role} في {project}.",
    },
    APPLICATION_WITHDRAWN: {
      title: "طلب التقديم اتسحب",
      body: "طلب {talent} لدور {role} اتسحب.",
    },
    BOOKING_ISSUED: {
      title: "عرض حجز جديد",
      body: "وصلك عرض من {producer} لدور {role} في {project}. أكّد اختيارك بالقبول أو الاعتذار.",
    },
    BOOKING_ACCEPTED: {
      title: "الحجز اتقبل",
      body: "وصلتك موافقة من {talent} على حجز دور {role}.",
    },
    BOOKING_DECLINED: {
      title: "اعتذار عن الحجز",
      body: "وصلك اعتذار من {talent} عن حجز دور {role}.",
      bodyWithReason:
        "وصلك اعتذار من {talent} عن حجز دور {role}. السبب: {reason}",
    },
    BOOKING_CANCELLED: {
      title: "الحجز اتلغى",
      body: "حجزك لدور {role} في {project} اتلغى بطلب من {producer}.",
      bodyWithReason:
        "حجزك لدور {role} في {project} اتلغى بطلب من {producer}. السبب: {reason}",
    },
    BOOKING_COMPLETED: {
      title: "الحجز خلص",
      body: "حجزك لدور {role} في {project} خلص.",
    },
    MESSAGE_RECEIVED: {
      title: "رسالة جديدة",
      body: "رسالة جديدة من {talent} بخصوص دور {role}.",
    },
    REVIEW_RECEIVED: {
      title: "تقييم جديد",
      body: "وصلك تقييم لشغلك من {talent}. دوس عشان تقراه.",
    },
    INVITE_RECEIVED: {
      title: "دعوة للتقديم",
      body: "دعوة من {producer} للتقديم على دور {role} في مشروع {project}.",
    },
    ROLE_MATCHED: {
      title: "دور جديد يناسبك",
      body: "عند {producer} كاستينج لدور {role} في {project}، والدور مناسب لملفك.",
    },
    PROJECT_DATES_CHANGED: {
      title: "مواعيد التصوير اتغيّرت",
      body: "فيه تعديل من {producer} على مواعيد تصوير {project}. شوف المواعيد الجديدة.",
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
      title: "اعتذار عن السيلف تيب",
      body: "وصلك اعتذار من {talent} عن طلب السيلف تيب لدور {role}.",
      bodyWithReason:
        "وصلك اعتذار من {talent} عن طلب السيلف تيب لدور {role}. السبب: {reason}",
    },
    TAPE_CANCELLED: {
      title: "طلب السيلف تيب اتلغى",
      body: "طلب السيلف تيب لدور {role} اتلغى بطلب من {producer}.",
    },
    VERIFICATION_APPROVED: {
      title: "حسابك اتوثّق",
      body: "وافقنا على طلب التوثيق. حسابك دلوقتي بيظهر بعلامة التوثيق.",
      titleIncomplete: "تم قبول جزء من التوثيق",
      bodyIncomplete:
        "وافقنا على جزء من طلب التوثيق. حسابك هيظهر بعلامة التوثيق أول ما كل المطلوب يتقبل.",
      titleRenewal: "تم قبول مستند للتجديد",
      bodyRenewal:
        "وافقنا على مستند من مستندات التجديد. توثيق حسابك هيتجدد أول ما كل المطلوب يتقبل.",
    },
    VERIFICATION_REJECTED: {
      title: "التوثيق محتاج مراجعة",
      body: "ماقدرناش نوثّق البيانات اللي بعتها. افتح التطبيق وجرّب تاني.",
      bodyWithReason: "ماقدرناش نوثّق البيانات اللي بعتها. {reason}",
    },
    SAVED_ROLE_DEADLINE: {
      title: "التقديم بيقفل قريب",
      body: "التقديم لدور {role} في {project} بيقفل خلال 24 ساعة.",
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
      body: "قيّم تجربتك مع {producer} في دور {role} في {project}.",
    },
    // --- QA 2026-11-02: moderation outcomes -----------------------------
    PROJECT_APPROVED: {
      title: "مشروعك اتنشر",
      body: "وافقنا على {project}، ودلوقتي المواهب تقدر تشوفه.",
    },
    PROJECT_REJECTED: {
      title: "مشروعك محتاج تعديل",
      body: "ماوافقناش على {project}. التفاصيل في التطبيق.",
      bodyWithReason: "ماوافقناش على {project}. السبب: {reason}",
    },
    MODERATION_WARNING: {
      title: "تنبيه من فريق المراجعة",
      body: "راجعنا بلاغ عن حسابك. من فضلك التزم بإرشادات المجتمع.",
      bodyWithReason: "راجعنا بلاغ عن حسابك: {reason}",
    },
    CONTENT_HIDDEN: {
      title: "المحتوى اتخفى",
      body: "بعد المراجعة، أخفينا {subjectLabel}{subjectQuoted}. لو عندك سؤال، كلّم الدعم.",
    },
    CONTENT_RESTORED: {
      title: "المحتوى ظاهر تاني",
      body: "رجّعنا {subjectLabel}{subjectQuoted} وبقى ظاهر تاني.",
    },
    REPORT_RESOLVED: {
      title: "راجعنا بلاغك",
      body: "شكرًا على بلاغك. فريقنا راجعه وأخد إجراء في اللي احتاج تدخل.",
    },
    // The count sits after a colon so the noun never has to agree with it
    // (٣ أدوار / ١١ دور): one sentence reads right for every number.
    SAVED_SEARCH_MATCH: {
      title: "أدوار جديدة لبحث «{search}»",
      body: "عدد الأدوار الجديدة اللي تناسب بحثك المحفوظ: {count}",
      titleOne: "دور جديد لبحث «{search}»",
      bodyOne: "فيه دور جديد يناسب بحثك.",
    },
    // Count after a colon again, so one sentence fits every number.
    CLIENT_PICKS_RECEIVED: {
      title: "العميل بعت اختياراته",
      body: "العميل بعت اختياراته لدور {role}. المفضّلين: {count}",
    },
    // "بعد {days} يوم" reads right for every number, like SHOOT_REMINDER.
    PRODUCER_VERIFICATION_EXPIRING: {
      title: "توثيق حسابك قرّب يخلص",
      body: "توثيق حسابك هينتهي بعد {days} يوم. جدّده عشان تقدر تنشر مشاريع جديدة.",
      bodyOne:
        "توثيق حسابك هينتهي خلال يوم. جدّده عشان تقدر تنشر مشاريع جديدة.",
    },
    PRODUCER_VERIFICATION_EXPIRED: {
      title: "توثيق حسابك خلص",
      body: "توثيق حسابك انتهى. مشاريعك المنشورة هتفضل ظاهرة، بس لازم تجدّده عشان تنشر مشاريع جديدة.",
    },
    // Count after a colon, so one sentence fits every number.
    REFERRAL_SEAT_EARNED: {
      title: "عندك دعوة زيادة",
      body: "حد من اللي دعيتهم اتوثّق حسابه. الدعوات الباقية: {seatsLeft}",
    },
    // Same neutrality as the English: no block, no reason.
    TALENT_UNAVAILABLE: {
      title: "تحديث بخصوص مشروعك",
      body: "{talent} مبقاش متاح لـ{project}.",
    },
    // Same neutrality: cancelled, no reason. Passive, so no gendered verb.
    PRODUCER_BOOKING_CANCELLED: {
      title: "الحجز اتلغى",
      body: "حجز {talent} لدور {role} في {project} اتلغى.",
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
  // --- Round 4 set 2 ------------------------------------------------------
  /**
   * "1" when a producer document was approved but the business verification
   * still waits on other documents (VERIFICATION_APPROVED). Absent otherwise.
   */
  incomplete?: string;
  /**
   * "1", with `incomplete`, when the producer is verified and the document
   * is toward renewing that verification. Absent otherwise.
   */
  renewal?: string;
  // --- Talent referral program --------------------------------------------
  /** Free invite seats after the one just earned (REFERRAL_SEAT_EARNED). */
  seatsLeft?: string;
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
  const one =
    derived.count === "1" || derived.days === "1" || derived.seatsLeft === "1";
  let body = one && tpl.bodyOne ? tpl.bodyOne : tpl.body;
  if (derived.reason && tpl.bodyWithReason) body = tpl.bodyWithReason;
  else if (derived.address && tpl.bodyWithAddress) body = tpl.bodyWithAddress;
  else if (derived.incomplete && derived.renewal && tpl.bodyRenewal) {
    body = tpl.bodyRenewal;
  } else if (derived.incomplete && tpl.bodyIncomplete) {
    body = tpl.bodyIncomplete;
  }
  let title = one && tpl.titleOne ? tpl.titleOne : tpl.title;
  if (derived.incomplete && derived.renewal && tpl.titleRenewal) {
    title = tpl.titleRenewal;
  } else if (derived.incomplete && tpl.titleIncomplete) {
    title = tpl.titleIncomplete;
  }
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
  "incomplete",
  "renewal",
  "seatsLeft",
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
