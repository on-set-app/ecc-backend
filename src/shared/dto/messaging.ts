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
  // UX phase B2: the USER message of this thread this one replies to.
  // Absent or null = not a reply. A message of another thread, an unknown
  // id or a SYSTEM line is 400 REPLY_TARGET_INVALID (params.reason).
  replyToMessageId: z.string().trim().min(1).max(64).nullable().optional(),
  // Optional: the app's own id for this message, made when its bubble
  // appears (a UUID fits). A retry with the same id by the same sender
  // returns the message already stored (and sends no second notification)
  // instead of creating another. Reused for a different thread → 409
  // CONFLICT, params.reason CLIENT_MESSAGE_ID_REUSED. 8–64 characters:
  // letters, digits, "-" and "_".
  clientMessageId: z
    .string()
    .trim()
    .min(8)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/)
    .nullish(),
});
export type SendMessageInput = z.infer<typeof SendMessageInput>;

/**
 * Update 5: how long after sending the sender can still edit a message.
 * Deleting has no time limit.
 */
export const MESSAGE_EDIT_WINDOW_MINUTES = 15;

/**
 * `PATCH /v1/threads/:id/messages/:messageId` — Update 5: the sender edits
 * their own USER message, within MESSAGE_EDIT_WINDOW_MINUTES of sending it.
 * The new text follows the send rules (trimmed, 1–2000 characters, contact
 * details masked and `flagged` worked out again while no booking is
 * accepted). Refusals: 404 MESSAGE_NOT_FOUND, 403 MESSAGE_NOT_YOURS, 409
 * MESSAGE_EDIT_WINDOW_CLOSED, 409 MESSAGE_DELETED; a closed or blocked chat
 * answers as a send does (THREAD_CLOSED / THREAD_BLOCKED). The same text
 * again changes nothing. Answers the MessageView.
 *
 * `DELETE /v1/threads/:id/messages/:messageId` — the sender deletes their
 * own USER message, at any time and in a closed chat too. Both sides then
 * read it as deleted (MessageView.deletedAt); its text is kept for reports
 * only and never returned to either side. A repeat answers the same view.
 * Refusals: 404 MESSAGE_NOT_FOUND, 403 MESSAGE_NOT_YOURS.
 *
 * Neither sends a push or changes an unread count; the other side sees the
 * change the next time the chat loads (or with `changedSince`).
 */
export const EditMessageInput = z.object({
  body: SendMessageInput.shape.body,
});
export type EditMessageInput = z.infer<typeof EditMessageInput>;

/**
 * `POST /v1/threads/:id/read` — mark the caller's side as caught up.
 * Sets talentLastReadAt or producerLastReadAt to NOW depending on
 * which side the actor is on.
 */
export const MarkThreadReadInput = z.object({}).strict();
export type MarkThreadReadInput = z.infer<typeof MarkThreadReadInput>;

/**
 * UX phase B2: `POST /v1/threads/:id/pin` — pin the thread for the caller's
 * side only. No body. Idempotent: a repeat keeps the first pin time.
 */
export const PinThreadInput = z.object({}).strict();
export type PinThreadInput = z.infer<typeof PinThreadInput>;

/**
 * UX phase B2: `POST /v1/threads/mark-all-read` — mark every thread the
 * caller can list (open and closed) as read on the caller's side. No body.
 */
export const MarkAllThreadsReadInput = z.object({}).strict();
export type MarkAllThreadsReadInput = z.infer<typeof MarkAllThreadsReadInput>;

/** How many threads had something unread for the caller and are now read. */
export const MarkAllThreadsReadResult = z.object({
  count: z.number().int().min(0),
});
export type MarkAllThreadsReadResult = z.infer<typeof MarkAllThreadsReadResult>;

// ---------------------------------------------------------------------------
// List queries
// ---------------------------------------------------------------------------

// UX phase B2: `?unread=` / `?pinned=` take the literal strings (no
// transform, so the pipe's input and output types match). Only "true"
// filters; "false" is the same as leaving the flag out.
export const ThreadListFlagValues = ["true", "false"] as const;

/** UX phase B2: the longest inbox search accepted, after trimming. */
export const THREAD_SEARCH_MAX_LENGTH = 100;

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
  // UX phase B2 inbox modes and search, combinable with the filters above:
  //   unread=true  threads whose unreadCount for the caller is > 0
  //   pinned=true  threads the caller pinned; with no state or status it
  //                lists them in every state (closed ones included)
  //   q            case-insensitive substring of the other person's name,
  //                the project title, the role title or a USER message's
  //                text, Arabic letter forms folded (أ إ آ ٱ = ا, ى = ي,
  //                ة = ه); blank = no search
  // The list order is pinned first (newest pin first), then lastMessageAt.
  unread: z.enum(ThreadListFlagValues).optional(),
  pinned: z.enum(ThreadListFlagValues).optional(),
  q: z.string().trim().max(THREAD_SEARCH_MAX_LENGTH).optional(),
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
  // Update 5: only the messages edited or deleted after this time, in the
  // same order and pages (newest first, `cursor` for the next page), so an
  // open chat can refresh the bubbles that changed. Absent = every message.
  changedSince: z.string().datetime({ offset: true }).optional(),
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
  // UX phase B7: on the producer's side of a guardian-managed child's
  // thread — the producer is writing to the child's guardian.
  guardianManaged: z.literal(true).optional(),
  guardianName: z.string().optional(),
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
  // Bookings and messages phase: who wrote the last message, as on
  // MessageView (`fromId`, `fromSide`). The inbox says "You · " when the
  // side is the reader's own (a project team writes on the PRODUCER side).
  // Both null for a SYSTEM line, an empty thread or a deleted sender.
  // Optional only for older servers.
  lastMessageFromId: z.string().nullable().optional(),
  lastMessageFromSide: z.enum(["TALENT", "PRODUCER"]).nullable().optional(),
  // The OTHER side of the thread, from the requesting user's POV.
  // Producer requesting → talent shape. Talent requesting → producer
  // shape. Inbox rows show the counterparty's avatar + name.
  counterparty: ThreadParticipantPreview,
  context: ThreadContextPreview,
  // UX phase B2: the REQUESTING user's pin (each side pins on its own; the
  // other side's pin is never shown). Optional for older clients; always
  // sent.
  pinned: z.boolean().optional(),
  pinnedAt: z.string().datetime().nullable().optional(),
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

/** UX phase B2: the longest quote excerpt, "…" included when cut. */
export const MESSAGE_QUOTE_EXCERPT_MAX = 100;

/**
 * UX phase B2: the message a reply answers, enough to draw the quote
 * without another request. `excerpt` is its current text as the reader
 * sees it, whitespace collapsed, at most MESSAGE_QUOTE_EXCERPT_MAX
 * characters (code points) with "…" when cut.
 */
export const MessageQuote = z.object({
  id: z.string(),
  kind: z.enum(MessageKindValues),
  // Sender user id and side; null when the sender's account row is gone.
  fromId: z.string().nullable(),
  fromSide: z.enum(["TALENT", "PRODUCER"]).nullable(),
  excerpt: z.string(),
  // Update 5: the replied-to message was deleted. The excerpt is then the
  // "This message was deleted" line in the reader's language, never the
  // original text. Optional for older clients; always sent.
  deleted: z.boolean().optional(),
});
export type MessageQuote = z.infer<typeof MessageQuote>;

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
  // UX phase B2: the message this one replies to; null when it is not a
  // reply (or its target row is gone). Optional for older clients; always
  // sent.
  replyTo: MessageQuote.nullable().optional(),
  // The `clientMessageId` the sender sent with this message, on the
  // sender's own messages only (lets the app match its bubble to the stored
  // copy); null on everyone else's and when none was sent. Optional for
  // older clients; always sent.
  clientMessageId: z.string().nullable().optional(),
  // Update 5: when the sender last edited the text; null if never. Optional
  // for older clients; always sent.
  editedAt: z.string().datetime().nullable().optional(),
  // Update 5: when the sender deleted the message; null if not deleted. A
  // deleted message has `body` = "This message was deleted" in the reader's
  // language (what older apps show), `flagged` false and `replyTo` null; its
  // text is never returned. Optional for older clients; always sent.
  deletedAt: z.string().datetime().nullable().optional(),
  // Update 5: on the reader's own USER message, until when they can still
  // edit it (sent time + MESSAGE_EDIT_WINDOW_MINUTES); null once that has
  // passed, when deleted, and on everyone else's messages. Optional for
  // older clients; always sent.
  editableUntil: z.string().datetime().nullable().optional(),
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
