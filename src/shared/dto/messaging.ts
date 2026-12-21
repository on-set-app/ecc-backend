import { z } from "zod";

import {
  ApplicationStatusValues,
  ConversationStatusValues,
  LeakageKindValues,
  MessageKindValues,
  ShootModeValues,
  ThreadStateValues,
} from "../enums";

import { BookingView } from "./booking";

// =============================================================================
// Messaging DTOs — Sprint 6.
// -----------------------------------------------------------------------------
// Per-application threading. Talent + producer share the same wire
// surface — the API filters by participant role server-side. System
// messages are read-only narrations of booking events that render
// inline with user messages.
// =============================================================================

// ---------------------------------------------------------------------------
// Write inputs
// ---------------------------------------------------------------------------

/**
 * `POST /v1/threads/:id/messages` — append a user message to an open
 * thread. Body trimmed; max 2000 chars (long enough for a paragraph,
 * short enough to discourage email-style monologues that belong off
 * the platform).
 */
export const SendMessageInput = z.object({
  body: z.string().trim().min(1).max(2000),
});
export type SendMessageInput = z.infer<typeof SendMessageInput>;

/**
 * `POST /v1/threads/:id/read` — mark the caller's side as caught up.
 * Sets talentLastReadAt or producerLastReadAt to NOW depending on
 * which side the actor is on.
 */
export const MarkThreadReadInput = z.object({}).strict();
export type MarkThreadReadInput = z.infer<typeof MarkThreadReadInput>;

// ---------------------------------------------------------------------------
// List queries
// ---------------------------------------------------------------------------

export const ListThreadsQuery = z.object({
  // 'open' shows only threads where closedAt IS NULL; 'all' includes
  // closed threads (for paper-trail review). Default 'open' since the
  // closed bucket bloats over time.
  state: z.enum(["open", "all"]).optional(),
  // ON-SET Phase 2: filter the inbox by conversation status (the mobile
  // inbox segments: All / Pending / Confirmed / Archived). Omitted =
  // no status filter. Served by the composite
  // (talentId|producerId, conversationStatus, lastMessageAt) indexes so
  // a filtered inbox stays a single index scan.
  status: z.enum(ConversationStatusValues).optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type ListThreadsQuery = z.infer<typeof ListThreadsQuery>;

export const ListMessagesQuery = z.object({
  // Cursor pagination is "before this message id" — the thread screen
  // loads newest first then scrolls up to load older. Direction is
  // implicit: backwards in time.
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ListMessagesQuery = z.infer<typeof ListMessagesQuery>;

// ---------------------------------------------------------------------------
// Read views
// ---------------------------------------------------------------------------

/** Counterparty preview shown on the thread row + thread header. */
export const ThreadParticipantPreview = z.object({
  // Generic actor view — talent uses displayName, producer uses
  // companyName as displayName. Avatar is talent's photo or null for
  // producer (we don't carry producer logos yet).
  displayName: z.string(),
  avatarUrl: z.string().url().nullable(),
  // 'TALENT' | 'PRODUCER' — drives bubble alignment + per-side
  // accent colors on mobile.
  role: z.enum(["TALENT", "PRODUCER"]),
  verified: z.boolean(),
  // The counterparty's PROFILE id (not user id): the ProducerProfile id
  // when the viewer is the talent, the TalentProfile id when the viewer is
  // the producer. The talent's thread Block menu posts it to
  // /v1/talents/me/block.
  profileId: z.string(),
});
export type ThreadParticipantPreview = z.infer<typeof ThreadParticipantPreview>;

/** Role + project context that anchors the thread header. */
export const ThreadContextPreview = z.object({
  applicationId: z.string(),
  roleId: z.string(),
  roleTitle: z.string(),
  projectId: z.string(),
  projectTitle: z.string(),
  // ON-SET Phase 2: shoot logistics for the thread-screen context strip.
  // Nullable — projects may not have locked dates when the conversation
  // starts. Sourced from the same role→project include the thread read
  // already hydrates (no extra query).
  shootStart: z.string().datetime().nullable(),
  shootEnd: z.string().datetime().nullable(),
  // Production round 1 — DAYS: the shoot is exactly shootDays (YYYY-MM-DD);
  // RANGE: every day in shootStart..shootEnd, shootDays [].
  shootMode: z.enum(ShootModeValues),
  shootDays: z.array(z.string()),
  projectCity: z.string().nullable(),
});
export type ThreadContextPreview = z.infer<typeof ThreadContextPreview>;

export const ThreadView = z.object({
  id: z.string(),
  state: z.enum(ThreadStateValues),
  // ON-SET Phase 2: denormalized conversation lifecycle — PENDING
  // (redaction on) | CONFIRMED (contact details allowed) | ARCHIVED
  // (read-only). Maintained exclusively by the messaging listener on
  // booking/application transitions; clients render it as an inbox tag
  // and gate the composer on it.
  conversationStatus: z.enum(ConversationStatusValues),
  closedAt: z.string().datetime().nullable(),
  /**
   * Round 4 simplification 02 — true only when the reader is the talent and
   * they have blocked this producer (the thread is closed because of it):
   * the app says "You blocked this producer". Always false for the
   * producer, who sees `state: CLOSED` / `closedAt` and "This conversation
   * is closed". False again after an unblock.
   */
  closedByBlock: z.boolean(),
  lastMessageAt: z.string().datetime(),
  // Unread count for the *requesting* user (computed server-side from
  // the messages.createdAt > {side}LastReadAt comparison).
  unreadCount: z.number().int().min(0),
  // Last message excerpt — single-row inbox preview, kept short. SYSTEM
  // messages render with a slightly different style on mobile so
  // `lastMessageKind` lets the inbox tag the row.
  lastMessageBody: z.string().nullable(),
  lastMessageKind: z.enum(MessageKindValues).nullable(),
  // The OTHER side of the thread, from the requesting user's POV.
  // Producer requesting → talent shape. Talent requesting → producer
  // shape. Inbox rows show the counterparty's avatar + name.
  counterparty: ThreadParticipantPreview,
  context: ThreadContextPreview,
});
export type ThreadView = z.infer<typeof ThreadView>;

/**
 * `GET /v1/threads/:id` — thread header + the state the thread screen
 * needs to render inline booking actions without extra round-trips:
 * the application's lifecycle status (drives the "Send booking offer"
 * affordance) and the application's LATEST booking (drives the offer
 * card). Inbox rows intentionally do NOT carry this — one join per
 * inbox row is a cost we refuse (see plan Global Constraints).
 */
export const ThreadDetailView = ThreadView.extend({
  applicationStatus: z.enum(ApplicationStatusValues),
  booking: BookingView.nullable(),
});
export type ThreadDetailView = z.infer<typeof ThreadDetailView>;

export const ThreadListResult = z.object({
  items: z.array(ThreadView),
  // Cumulative unread count across ALL the user's open threads — drives
  // the messages-tab badge dot. Always reflects the canonical total
  // regardless of pagination.
  totalUnreadCount: z.number().int().min(0),
  nextCursor: z.string().nullable(),
});
export type ThreadListResult = z.infer<typeof ThreadListResult>;

/**
 * Single message row. Sender preview is intentionally compact — the
 * thread already shows the counterparty in its header, so the bubble
 * itself only needs alignment + style cues.
 */
export const MessageView = z.object({
  id: z.string(),
  threadId: z.string(),
  kind: z.enum(MessageKindValues),
  body: z.string(),
  // For USER messages: the sender's user id (so mobile can right-align
  // own messages). NULL for SYSTEM messages.
  fromId: z.string().nullable(),
  // For USER messages: caller-friendly sender label (talent display name
  // or producer company name). NULL for SYSTEM messages.
  fromDisplayName: z.string().nullable(),
  // Anti-leakage signal — the original body had a phone/email/URL
  // stripped or partially masked. Mobile renders a small footnote on
  // flagged bubbles so the SENDER knows their content was sanitized.
  // Recipient does not see the flag (it'd just call attention to the
  // missing content). SYSTEM messages are never flagged.
  flagged: z.boolean(),
  // UX phase B6: which side of the thread wrote a USER message (a project's
  // team members write on the PRODUCER side under their own fromId, so
  // comparing fromId alone puts a teammate's bubble on the wrong side).
  // NULL for SYSTEM messages and for a sender whose account is gone.
  fromSide: z.enum(["TALENT", "PRODUCER"]).nullable().optional(),
  // UX phase B6: on a producer's USER message, the sender's own producer
  // profile id (a team member's, not always the thread's producerId), so the
  // talent can block whoever wrote. NULL otherwise.
  fromProducerId: z.string().nullable().optional(),
  // For SYSTEM messages: the upstream domain event name, e.g.
  // 'booking.issued'. Mobile uses this to pick a SYSTEM bubble icon.
  systemEventType: z.string().nullable(),
  // For booking-narration SYSTEM messages: the referenced booking id.
  // Mobile renders the interactive offer card when this matches the
  // thread's embedded booking. NULL otherwise.
  bookingId: z.string().nullable(),
  createdAt: z.string().datetime(),
});
export type MessageView = z.infer<typeof MessageView>;

export const MessageListResult = z.object({
  items: z.array(MessageView),
  // Cursor for older messages (chronologically before items[items.length-1]).
  // NULL when no older messages remain.
  nextCursor: z.string().nullable(),
});
export type MessageListResult = z.infer<typeof MessageListResult>;

// ---------------------------------------------------------------------------
// Anti-leakage feedback
// ---------------------------------------------------------------------------

/**
 * Returned alongside the persisted message when the body was sanitized.
 * Mobile uses this to render a one-line caption beneath the sender's
 * own bubble: "We removed a phone number — share contact details after
 * the booking is accepted."
 */
export const SanitizationReport = z.object({
  detected: z.array(z.enum(LeakageKindValues)),
  // True when the message was BLOCKED outright (not just sanitized).
  // Sprint 6 default: never block, always sanitize + flag — but the
  // shape is here so a future moderation policy can switch behaviour
  // per-message-kind without a breaking change.
  blocked: z.boolean(),
});
export type SanitizationReport = z.infer<typeof SanitizationReport>;

/** Response shape for `POST /v1/threads/:id/messages`. */
export const SendMessageResult = z.object({
  message: MessageView,
  sanitization: SanitizationReport.nullable(),
});
export type SendMessageResult = z.infer<typeof SendMessageResult>;

// ---------------------------------------------------------------------------
// Unread count micro-endpoint
// ---------------------------------------------------------------------------

/**
 * `GET /v1/threads/me/unread-count` — fast path for the messages-tab
 * badge. Intentionally separate from `/notifications/me/unread-count`
 * because messaging unread count drives a different badge and we want
 * to keep the queries indexed independently.
 */
export const ThreadUnreadCountResult = z.object({
  totalUnreadCount: z.number().int().min(0),
});
export type ThreadUnreadCountResult = z.infer<typeof ThreadUnreadCountResult>;
