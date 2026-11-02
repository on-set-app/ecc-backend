import type { NotificationType } from "@shared";

// =============================================================================
// Notification rendering templates.
// -----------------------------------------------------------------------------
// Title/body strings are baked at write time using the recipient's locale.
// Live for a long time in the database, so renames are breaking. Adding a
// new locale: copy the `en` block to a new key and translate in place.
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
//               are only used when the reason is present.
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
      body: "Your verification was approved. Your document has been deleted.",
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
    // --- QA 2026-11-02: moderation outcomes ------------------------------
    // {subject} is pre-phrased by the caller ("your profile", 'your project
    // "X"') so the sentence reads naturally in both locales.
    PROJECT_APPROVED: {
      title: "Your project is live",
      body: "{project} passed review and is now visible to talent.",
    },
    PROJECT_REJECTED: {
      title: "Your project needs changes",
      body: "{project} was not approved. Open it to see what to fix.",
      bodyWithReason: "{project} was not approved: {reason}",
    },
    MODERATION_WARNING: {
      title: "A warning on your account",
      body: "A report about your account was upheld. Please follow the community guidelines.",
      bodyWithReason: "A report about your account was upheld: {reason}",
    },
    CONTENT_HIDDEN: {
      title: "Content hidden",
      body: "An admin hid {subject} after a review. Others can no longer see it.",
      bodyWithReason: "An admin hid {subject}: {reason}",
    },
    CONTENT_RESTORED: {
      title: "Visible again",
      body: "An admin restored {subject}. Others can see it again.",
    },
    REPORT_RESOLVED: {
      title: "Your report was reviewed",
      body: "Thanks for reporting. Our team reviewed it and acted where needed.",
    },
  },
  ar: {
    APPLICATION_SHORTLISTED: {
      title: "تم اختيارك للقائمة المختصرة",
      body: "اختارتك {producer} في القائمة المختصرة لدور {role} في مشروع {project}.",
    },
    APPLICATION_REJECTED: {
      title: "تحديث التقديم",
      body: "اعتذرت {producer} عن تقديمك لدور {role} في مشروع {project}.",
    },
    APPLICATION_WITHDRAWN: {
      title: "تم سحب التقديم",
      body: "سحب/سحبت {talent} تقديمه/تقديمها لدور {role}.",
    },
    BOOKING_ISSUED: {
      title: "عرض حجز جديد",
      body: "عرضت عليك {producer} دور {role} في مشروع {project}. اقبل أو ارفض للتأكيد.",
    },
    BOOKING_ACCEPTED: {
      title: "تم قبول الحجز",
      body: "قبل/قبلت {talent} حجزك لدور {role}.",
    },
    BOOKING_DECLINED: {
      title: "تم رفض الحجز",
      body: "رفض/رفضت {talent} حجزك لدور {role}.",
      bodyWithReason: "رفض/رفضت {talent} حجزك لدور {role}. السبب: {reason}",
    },
    BOOKING_CANCELLED: {
      title: "تم إلغاء الحجز",
      body: "ألغت {producer} حجزك لدور {role} في مشروع {project}.",
      bodyWithReason:
        "ألغت {producer} حجزك لدور {role} في مشروع {project}. السبب: {reason}",
    },
    BOOKING_COMPLETED: {
      title: "انتهى الحجز",
      body: "حجزك لدور {role} في مشروع {project} اكتمل الآن.",
    },
    MESSAGE_RECEIVED: {
      title: "رسالة جديدة",
      body: "بعت/بعتت {talent} رسالة بخصوص دور {role}.",
    },
    REVIEW_RECEIVED: {
      title: "مراجعة جديدة",
      body: "قيّم/قيّمت {talent} شغلك — اضغط للقراءة.",
    },
    INVITE_RECEIVED: {
      title: "دعوة للتقديم",
      body: "دعتك {producer} للتقديم على دور {role} في مشروع {project}.",
    },
    ROLE_MATCHED: {
      title: "دور جديد يناسبك",
      body: "{producer} بتبحث عن {role} في مشروع {project} — مناسب لملفك.",
    },
    PROJECT_DATES_CHANGED: {
      title: "تغيّرت مواعيد التصوير",
      body: "{producer} غيّر مواعيد تصوير {project} — راجع المواعيد الجديدة.",
    },
    TAPE_REQUESTED: {
      title: "مطلوب سيلف تيب",
      body: "طلبت منك {producer} سيلف تيب لدور {role} في مشروع {project}.",
    },
    TAPE_SUBMITTED: {
      title: "وصل السيلف تيب",
      body: "بعت/بعتت {talent} السيلف تيب لدور {role}.",
    },
    TAPE_DECLINED: {
      title: "تم رفض طلب السيلف تيب",
      body: "اعتذر/اعتذرت {talent} عن طلب السيلف تيب لدور {role}.",
      bodyWithReason:
        "اعتذر/اعتذرت {talent} عن طلب السيلف تيب لدور {role}. السبب: {reason}",
    },
    TAPE_CANCELLED: {
      title: "تم إلغاء طلب السيلف تيب",
      body: "ألغت {producer} طلب السيلف تيب لدور {role}.",
    },
    VERIFICATION_APPROVED: {
      title: "تم توثيق حسابك",
      body: "تمت الموافقة على التوثيق، واتمسحت صورة المستند.",
    },
    VERIFICATION_REJECTED: {
      title: "التوثيق محتاج مراجعة",
      body: "ماقدرناش نأكد المستند. افتح التطبيق وجرب تاني.",
      bodyWithReason: "ماقدرناش نأكد المستند. {reason}",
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
      body: "قيّم {producer} على دور {role} في {project}.",
    },
    // --- QA 2026-11-02: moderation outcomes ------------------------------
    PROJECT_APPROVED: {
      title: "مشروعك اتنشر",
      body: "{project} عدّى المراجعة وبقى ظاهر للمواهب.",
    },
    PROJECT_REJECTED: {
      title: "مشروعك محتاج تعديل",
      body: "{project} ماتوافقش عليه. افتحه وشوف المطلوب.",
      bodyWithReason: "{project} ماتوافقش عليه: {reason}",
    },
    MODERATION_WARNING: {
      title: "تنبيه على حسابك",
      body: "اتأكدنا من بلاغ عن حسابك. من فضلك التزم بإرشادات المنصة.",
      bodyWithReason: "اتأكدنا من بلاغ عن حسابك: {reason}",
    },
    CONTENT_HIDDEN: {
      title: "اتخفى محتوى ليك",
      body: "الإدارة خبّت {subject} بعد مراجعة، ومابقاش ظاهر لحد.",
      bodyWithReason: "الإدارة خبّت {subject}: {reason}",
    },
    CONTENT_RESTORED: {
      title: "المحتوى رجع يظهر",
      body: "الإدارة رجّعت {subject}، وبقى ظاهر تاني.",
    },
    REPORT_RESOLVED: {
      title: "راجعنا البلاغ",
      body: "شكرًا على البلاغ. الفريق راجعه واتصرف لو كان فيه داعي.",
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
  /** QA 2026-11-02: moderated thing, pre-phrased per locale by the caller. */
  subject?: string;
}

export interface RenderedNotification {
  readonly title: string;
  readonly body: string;
}

function applyTokens(template: string, tokens: RenderTokens): string {
  // Naive {token} replacement; templates are static so no escaping needed.
  // Missing tokens fall through as empty strings to avoid leaking the
  // literal {token} placeholder if a payload is malformed.
  return template.replace(/\{(\w+)\}/g, (_, key: string) => {
    const value = tokens[key as keyof RenderTokens];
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
  // Variant selection is deliberately ordered and mutually exclusive: no
  // template defines both, and a reason is the more specific signal.
  let body = tpl.body;
  if (tokens.reason && tpl.bodyWithReason) body = tpl.bodyWithReason;
  else if (tokens.address && tpl.bodyWithAddress) body = tpl.bodyWithAddress;
  return {
    title: applyTokens(tpl.title, tokens),
    body: applyTokens(body, tokens),
  };
}

/** Narrow an arbitrary string to a supported locale, defaulting to 'en'. */
export function coerceLocale(raw: string | null | undefined): SupportedLocale {
  if (raw === "ar" || raw === "en") return raw;
  return "en";
}
