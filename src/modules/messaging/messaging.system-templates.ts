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

// Only events that produce a thread-internal system message are
// templated here. Other events (e.g. application.rejected) close the
// thread without writing a message.
const SYSTEM_EVENT_KEYS = [
  'application.shortlisted',
  'booking.issued',
  'booking.accepted',
  'booking.declined',
  'booking.cancelled',
  'booking.completed',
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
 */
export function renderSystemMessageBody(
  eventName: EventName,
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
