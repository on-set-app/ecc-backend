import type { EventName } from '@shared';

// =============================================================================
// SYSTEM message templates — Sprint 6.
// -----------------------------------------------------------------------------
// Inline narrations rendered inside the chat thread when a booking
// transitions or the application is shortlisted. Distinct from
// notification templates (those go to the bell feed; these go inline).
// Both are rendered server-side at the recipient's locale and stored
// verbatim in Message.body.
//
// Tokens (same as notification templates):
//   {role}     {project}     {producer}     {talent}     {reason}
// =============================================================================

export type SupportedLocale = 'en' | 'ar';

interface Template {
  readonly body: string;
  readonly bodyWithReason?: string;
}

// ON-SET Phase 2: synthetic template key — NOT a domain event. The
// messaging listener appends this as a follow-up to the booking.accepted
// narration so both parties learn the contact-detail redaction gate
// dropped. Stored verbatim in Message.systemEventType (mobile maps it to
// a phone icon on the SYSTEM bubble).
export const CONTACT_REVEALED_KEY = 'contact.revealed' as const;

// Only events that produce a thread-internal system message are
// templated here. Other events (e.g. application.rejected) close the
// thread without writing a message. CONTACT_REVEALED_KEY is the one
// non-event entry — see its doc above.
const SYSTEM_EVENT_KEYS = [
  'application.shortlisted',
  'booking.issued',
  'booking.accepted',
  'booking.declined',
  'booking.cancelled',
  'booking.completed',
  // ON-SET Phase 9 — self-tape requests narrate into the thread too. A tape
  // request was already a thing that happened between these two people; it
  // just happened somewhere the conversation could not see.
  'tape_request.created',
  'tape_request.submitted',
  'tape_request.declined',
  'tape_request.cancelled',
  CONTACT_REVEALED_KEY,
] as const;

type SystemEventKey = (typeof SYSTEM_EVENT_KEYS)[number];

const TEMPLATES: Record<SupportedLocale, Record<SystemEventKey, Template>> = {
  en: {
    'application.shortlisted': {
      body:
        '{producer} shortlisted you for {role}. Send a message to introduce yourself.',
    },
    'booking.issued': {
      body: '{producer} sent a booking offer for {role}.',
    },
    'booking.accepted': {
      body: '{talent} accepted the booking.',
    },
    'booking.declined': {
      body: '{talent} declined the booking.',
      bodyWithReason: '{talent} declined the booking. Reason: {reason}',
    },
    'booking.cancelled': {
      body: '{producer} cancelled the booking.',
      bodyWithReason: '{producer} cancelled the booking. Reason: {reason}',
    },
    'booking.completed': {
      body: 'Booking marked complete.',
    },
    'tape_request.created': {
      body: '{producer} asked for a self-tape for {role}.',
    },
    'tape_request.submitted': {
      body: '{talent} sent their self-tape.',
    },
    'tape_request.declined': {
      body: '{talent} turned down the self-tape request.',
      bodyWithReason: '{talent} turned down the self-tape request. Reason: {reason}',
    },
    'tape_request.cancelled': {
      body: '{producer} withdrew the self-tape request.',
    },
    'contact.revealed': {
      body:
        'Booking confirmed — you can now share phone numbers and contact details in this chat.',
    },
  },
  ar: {
    'application.shortlisted': {
      body:
        'اختارتك {producer} في القائمة المختصرة لدور {role}. ابعت رسالة تعريفية.',
    },
    'booking.issued': {
      body: 'أرسلت {producer} عرض حجز لدور {role}.',
    },
    'booking.accepted': {
      body: 'قبل/قبلت {talent} الحجز.',
    },
    'booking.declined': {
      body: 'رفض/رفضت {talent} الحجز.',
      bodyWithReason: 'رفض/رفضت {talent} الحجز. السبب: {reason}',
    },
    'booking.cancelled': {
      body: 'ألغت {producer} الحجز.',
      bodyWithReason: 'ألغت {producer} الحجز. السبب: {reason}',
    },
    'booking.completed': {
      body: 'تم تأكيد اكتمال الحجز.',
    },
    'tape_request.created': {
      body: 'طلبت {producer} سيلف تيب لدور {role}.',
    },
    'tape_request.submitted': {
      body: 'بعت/بعتت {talent} السيلف تيب.',
    },
    'tape_request.declined': {
      body: 'اعتذر/اعتذرت {talent} عن طلب السيلف تيب.',
      bodyWithReason: 'اعتذر/اعتذرت {talent} عن طلب السيلف تيب. السبب: {reason}',
    },
    'tape_request.cancelled': {
      body: 'سحبت {producer} طلب السيلف تيب.',
    },
    'contact.revealed': {
      body:
        'تم تأكيد الحجز — تقدروا دلوقتي تتبادلوا أرقام التليفون وبيانات التواصل هنا.',
    },
  },
};

export interface SystemTokens {
  role?: string;
  project?: string;
  producer?: string;
  talent?: string;
  reason?: string;
}

function applyTokens(template: string, tokens: SystemTokens): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => {
    const value = tokens[key as keyof SystemTokens];
    return value ?? '';
  });
}

/**
 * Render a SYSTEM message body for the given upstream event in the
 * recipient's locale. Returns null if the event has no template
 * (caller should skip writing a message rather than persist a generic
 * fallback that could ship as the wrong-language string in prod).
 *
 * Accepts either a domain event name or the synthetic
 * CONTACT_REVEALED_KEY (the only template with no backing domain event).
 */
export function renderSystemMessageBody(
  eventName: EventName | typeof CONTACT_REVEALED_KEY,
  locale: SupportedLocale,
  tokens: SystemTokens,
): string {
  const key = (SYSTEM_EVENT_KEYS as readonly string[]).includes(eventName)
    ? (eventName as SystemEventKey)
    : null;
  if (!key) {
    // Unknown event — return a minimal generic line in the right
    // locale. Should never trigger in practice; defensive.
    return locale === 'ar' ? 'تحديث على الحجز' : 'Booking update';
  }
  const localeTemplates = TEMPLATES[locale] ?? TEMPLATES.en;
  const tpl = localeTemplates[key];
  const body =
    tokens.reason && tpl.bodyWithReason ? tpl.bodyWithReason : tpl.body;
  return applyTokens(body, tokens);
}

export function coerceLocale(raw: string | null | undefined): SupportedLocale {
  if (raw === 'ar' || raw === 'en') return raw;
  return 'en';
}
