import type { EventName } from "@shared";

import { redactContactDetails } from "../../common/anti-leakage/anti-leakage";

// =============================================================================
// SYSTEM message templates — Sprint 6.
// -----------------------------------------------------------------------------
// Inline narrations rendered inside the chat thread when a booking
// transitions or the application is shortlisted. Distinct from
// notification templates (those go to the bell feed; these go inline).
// QA 2026-11-02: the tokens are stored on the row (Message.systemParams)
// and the line is rendered at READ time for the viewer — their locale and
// their side of the thread. Message.body keeps the write-time rendering
// (recipient's locale and side) as the fallback for older rows.
//
// Tokens (same as notification templates):
//   {role}     {project}     {producer}     {talent}     {reason}
// =============================================================================

export type SupportedLocale = "en" | "ar";

/** Whose side of the thread the line is rendered for. */
export type SystemAudience = "TALENT" | "PRODUCER";

interface Template {
  readonly body: string;
  readonly bodyWithReason?: string;
}

// QA 2026-11-02: every line is written once per side. Both participants read
// the same row, so a single talent-addressed line ("shortlisted you… send a
// message") showed up on the producer's screen too. The actor reads their
// own action in the second person ("You cancelled the booking"); the other
// side reads it with the actor's name.
interface AudienceTemplates {
  readonly TALENT: Template;
  readonly PRODUCER: Template;
}

function both(template: Template): AudienceTemplates {
  return { TALENT: template, PRODUCER: template };
}

// ON-SET Phase 2: synthetic template key — NOT a domain event. The
// messaging listener appends this as a follow-up to the booking.accepted
// narration so both parties learn the contact-detail redaction gate
// dropped. Stored verbatim in Message.systemEventType (mobile maps it to
// a phone icon on the SYSTEM bubble).
export const CONTACT_REVEALED_KEY = "contact.revealed" as const;

// Only events that produce a thread-internal system message are
// templated here. Other events (e.g. application.rejected) close the
// thread without writing a message. CONTACT_REVEALED_KEY is the one
// non-event entry — see its doc above.
const SYSTEM_EVENT_KEYS = [
  "application.shortlisted",
  "booking.issued",
  "booking.accepted",
  "booking.declined",
  "booking.cancelled",
  "booking.completed",
  // ON-SET Phase 9 — self-tape requests narrate into the thread too. A tape
  // request was already a thing that happened between these two people; it
  // just happened somewhere the conversation could not see.
  "tape_request.created",
  "tape_request.submitted",
  "tape_request.declined",
  "tape_request.cancelled",
  CONTACT_REVEALED_KEY,
] as const;

type SystemEventKey = (typeof SYSTEM_EVENT_KEYS)[number];

// Arabic is gender-neutral by construction: the reader's own actions use the
// second-person past ("قبلت", "ألغيت", "بعت"), which is written the same for
// a man and a woman, and the other party's actions use passive or nominal
// forms ("تم قبول الحجز من…") so the actor's name never drives a gendered
// verb. No slash wording.
const TEMPLATES: Record<
  SupportedLocale,
  Record<SystemEventKey, AudienceTemplates>
> = {
  en: {
    "application.shortlisted": {
      TALENT: {
        body: "{producer} shortlisted you for {role}. Send a message to introduce yourself.",
      },
      PRODUCER: {
        body: "You shortlisted {talent} for {role}. Send a message to get started.",
      },
    },
    "booking.issued": {
      TALENT: { body: "{producer} sent you a booking offer for {role}." },
      PRODUCER: { body: "You sent {talent} a booking offer for {role}." },
    },
    "booking.accepted": {
      TALENT: { body: "You accepted the booking for {role}." },
      PRODUCER: { body: "{talent} accepted the booking for {role}." },
    },
    "booking.declined": {
      TALENT: {
        body: "You declined the booking.",
        bodyWithReason: "You declined the booking. Reason: {reason}",
      },
      PRODUCER: {
        body: "{talent} declined the booking.",
        bodyWithReason: "{talent} declined the booking. Reason: {reason}",
      },
    },
    "booking.cancelled": {
      TALENT: {
        body: "{producer} cancelled the booking.",
        bodyWithReason: "{producer} cancelled the booking. Reason: {reason}",
      },
      PRODUCER: {
        body: "You cancelled the booking.",
        bodyWithReason: "You cancelled the booking. Reason: {reason}",
      },
    },
    "booking.completed": both({ body: "Booking marked complete." }),
    "tape_request.created": {
      TALENT: { body: "{producer} asked you for a self-tape for {role}." },
      PRODUCER: { body: "You asked {talent} for a self-tape for {role}." },
    },
    "tape_request.submitted": {
      TALENT: { body: "You sent your self-tape." },
      PRODUCER: { body: "{talent} sent their self-tape." },
    },
    "tape_request.declined": {
      TALENT: {
        body: "You turned down the self-tape request.",
        bodyWithReason:
          "You turned down the self-tape request. Reason: {reason}",
      },
      PRODUCER: {
        body: "{talent} turned down the self-tape request.",
        bodyWithReason:
          "{talent} turned down the self-tape request. Reason: {reason}",
      },
    },
    "tape_request.cancelled": {
      TALENT: { body: "{producer} withdrew the self-tape request." },
      PRODUCER: { body: "You withdrew the self-tape request." },
    },
    "contact.revealed": both({
      body: "Booking confirmed — you can now share phone numbers and contact details in this chat.",
    }),
  },
  ar: {
    "application.shortlisted": {
      TALENT: {
        body: "تم اختيارك في القائمة المختصرة لدور {role} من {producer}. رسالة تعريف قصيرة بتفرق.",
      },
      PRODUCER: {
        body: "اخترت {talent} للقائمة المختصرة لدور {role}. المحادثة مفتوحة دلوقتي.",
      },
    },
    "booking.issued": {
      TALENT: { body: "وصلك عرض حجز من {producer} لدور {role}." },
      PRODUCER: { body: "بعت عرض حجز لـ{talent} لدور {role}." },
    },
    "booking.accepted": {
      TALENT: { body: "قبلت الحجز لدور {role}." },
      PRODUCER: { body: "تم قبول الحجز لدور {role} من {talent}." },
    },
    "booking.declined": {
      TALENT: {
        body: "رفضت الحجز.",
        bodyWithReason: "رفضت الحجز. السبب: {reason}",
      },
      PRODUCER: {
        body: "تم رفض الحجز من {talent}.",
        bodyWithReason: "تم رفض الحجز من {talent}. السبب: {reason}",
      },
    },
    "booking.cancelled": {
      TALENT: {
        body: "تم إلغاء الحجز من {producer}.",
        bodyWithReason: "تم إلغاء الحجز من {producer}. السبب: {reason}",
      },
      PRODUCER: {
        body: "ألغيت الحجز.",
        bodyWithReason: "ألغيت الحجز. السبب: {reason}",
      },
    },
    "booking.completed": both({ body: "تم تأكيد اكتمال الحجز." }),
    "tape_request.created": {
      TALENT: { body: "طلب سيلف تيب من {producer} لدور {role}." },
      PRODUCER: { body: "طلبت سيلف تيب من {talent} لدور {role}." },
    },
    "tape_request.submitted": {
      TALENT: { body: "بعت السيلف تيب." },
      PRODUCER: { body: "وصل السيلف تيب من {talent}." },
    },
    "tape_request.declined": {
      TALENT: {
        body: "اعتذرت عن طلب السيلف تيب.",
        bodyWithReason: "اعتذرت عن طلب السيلف تيب. السبب: {reason}",
      },
      PRODUCER: {
        body: "تم الاعتذار عن طلب السيلف تيب من {talent}.",
        bodyWithReason:
          "تم الاعتذار عن طلب السيلف تيب من {talent}. السبب: {reason}",
      },
    },
    "tape_request.cancelled": {
      TALENT: { body: "تم سحب طلب السيلف تيب من {producer}." },
      PRODUCER: { body: "سحبت طلب السيلف تيب." },
    },
    "contact.revealed": both({
      body: "تم تأكيد الحجز — تقدروا دلوقتي تتبادلوا أرقام التليفون وبيانات التواصل هنا.",
    }),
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
    return value ?? "";
  });
}

/**
 * Render a SYSTEM message body for the given upstream event, in `locale`,
 * for the `audience` side of the thread. Called at write time (the stored
 * fallback, rendered for the recipient) and again at read time for the
 * viewer, from the row's stored tokens.
 *
 * Accepts either a domain event name or the synthetic
 * CONTACT_REVEALED_KEY (the only template with no backing domain event).
 */
export function renderSystemMessageBody(
  eventName: EventName | typeof CONTACT_REVEALED_KEY | string,
  locale: SupportedLocale,
  tokens: SystemTokens,
  audience: SystemAudience,
): string {
  const key = (SYSTEM_EVENT_KEYS as readonly string[]).includes(eventName)
    ? (eventName as SystemEventKey)
    : null;
  if (!key) {
    // Unknown event — return a minimal generic line in the right
    // locale. Should never trigger in practice; defensive.
    return locale === "ar" ? "تحديث على الحجز" : "Booking update";
  }
  const localeTemplates = TEMPLATES[locale] ?? TEMPLATES.en;
  const tpl = localeTemplates[key][audience];
  // The reason is free text a person typed: same contact redaction as chat.
  const reason = redactContactDetails(tokens.reason);
  const body = reason && tpl.bodyWithReason ? tpl.bodyWithReason : tpl.body;
  return applyTokens(body, { ...tokens, reason });
}

const SYSTEM_TOKEN_KEYS = [
  "role",
  "project",
  "producer",
  "talent",
  "reason",
] as const satisfies ReadonlyArray<keyof SystemTokens>;

/** Narrow a stored `systemParams` JSON value back to SystemTokens. */
export function toSystemTokens(raw: unknown): SystemTokens | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const source = raw as Record<string, unknown>;
  const tokens: SystemTokens = {};
  for (const key of SYSTEM_TOKEN_KEYS) {
    const value = source[key];
    if (typeof value === "string") tokens[key] = value;
  }
  return tokens;
}

export function coerceLocale(raw: string | null | undefined): SupportedLocale {
  if (raw === "ar" || raw === "en") return raw;
  return "en";
}
