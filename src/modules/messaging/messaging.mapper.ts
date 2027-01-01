import type {
  ApplicationStatus,
  Message,
  ProducerProfile,
  Project,
  Role,
  TalentProfile,
  Thread,
  User,
  UserRole,
} from "@prisma/client";

import {
  MESSAGE_EDIT_WINDOW_MINUTES,
  MESSAGE_QUOTE_EXCERPT_MAX,
  MessageKinds,
  type MessageQuote,
  type MessageView,
  type ThreadContextPreview,
  type ThreadParticipantPreview,
  type ThreadView,
} from "@shared";

import { isGuardianManaged } from "../guardian/minor-reach";
import { CONTACT_REDACTION_MARKER } from "../moderation/moderation.constants";

import {
  DELETED_MESSAGE_BODY,
  renderSystemMessageBody,
  renderNeutralSystemMessageBody,
  toSystemTokens,
  type SupportedLocale,
} from "./messaging.system-templates";

// =============================================================================
// Messaging read-model assembly.
// -----------------------------------------------------------------------------
// Threads expose a per-viewer projection: the same row reads differently
// for the talent (counterparty = producer) vs the producer (counterparty =
// talent), and the unread count comes from the matching `*LastReadAt`
// column. The `viewer` parameter on toThreadView selects the side.
// =============================================================================

export type ThreadWithEmbeds = Thread & {
  application: {
    id: string;
    role: Role & { project: Project };
  };
  talent: TalentProfile & {
    user: { id: string };
    mediaAssets: Array<{
      url: string;
      isPrimary: boolean;
      kind: string;
      deletedAt: Date | null;
    }>;
  };
  producer: ProducerProfile & { user: { id: string } };
  // Single most-recent message — pulled in the same query so the inbox
  // row preview is a flat read.
  messages: Pick<
    Message,
    | "id"
    | "body"
    | "kind"
    | "fromId"
    | "createdAt"
    | "systemEventType"
    | "systemParams"
    | "deletedAt"
  >[];
};

// Single-thread read shape — extends the base embed with the application's
// lifecycle status. Only the `GET /threads/:id` path hydrates this (via the
// repository's threadDetailInclude); the inbox list path uses the base type
// and never pays for the extra column.
export type ThreadWithApplicationStatus = ThreadWithEmbeds & {
  application: ThreadWithEmbeds["application"] & { status: ApplicationStatus };
};

/** UX phase B2: the replied-to message, as much as its quote needs. */
export type MessageQuoteSource = Pick<
  Message,
  "id" | "kind" | "body" | "fromId" | "systemEventType" | "systemParams"
> & {
  from: { role: UserRole } | null;
  // Update 5: a deleted target quotes the "deleted" line, never its text.
  deletedAt?: Date | null;
};

export type MessageWithFromUser = Message & {
  from:
    | (User & {
        talentProfile: { displayName: string } | null;
        producerProfile: { id: string; companyName: string } | null;
      })
    | null;
  replyTo: MessageQuoteSource | null;
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function pickPrimaryPhoto(
  media: Array<{
    url: string;
    thumbUrl?: string | null;
    isPrimary: boolean;
    kind: string;
    deletedAt: Date | null;
  }>,
): string | null {
  const primary = media.find(
    (m) => m.isPrimary && m.kind === "IMAGE" && m.deletedAt === null,
  );
  // Inbox avatars are tiny — serve the thumbnail when one exists.
  return primary?.thumbUrl ?? primary?.url ?? null;
}

function senderDisplayName(from: MessageWithFromUser["from"]): string | null {
  if (!from) return null;
  if (from.role === "TALENT" && from.talentProfile) {
    return from.talentProfile.displayName;
  }
  if (from.role === "PRODUCER" && from.producerProfile) {
    return from.producerProfile.companyName;
  }
  return null;
}

/**
 * UX phase B6: the side of the thread a USER message came from, by its
 * sender's role (a project's team members are producers, on its PRODUCER
 * side). Null for SYSTEM lines and a sender who is gone.
 */
function senderSide(message: MessageWithFromUser): MessageView["fromSide"] {
  if (message.kind !== MessageKinds.User || !message.from) return null;
  if (message.from.role === "TALENT") return "TALENT";
  if (message.from.role === "PRODUCER") return "PRODUCER";
  return null;
}

/**
 * UX phase B6: the producer profile behind a producer's USER message, so a
 * talent can block the team member who wrote it, not only the project's
 * producer. Null for SYSTEM lines and talent messages.
 */
function senderProducerId(message: MessageWithFromUser): string | null {
  if (message.kind !== MessageKinds.User) return null;
  return message.from?.producerProfile?.id ?? null;
}

// ---------------------------------------------------------------------------
// Thread context — role + project anchors that show up in the thread header
// ---------------------------------------------------------------------------

export function toThreadContext(
  thread: ThreadWithEmbeds,
): ThreadContextPreview {
  const role = thread.application.role;
  return {
    applicationId: thread.applicationId,
    roleId: role.id,
    roleTitle: role.title,
    projectId: role.project.id,
    projectTitle: role.project.title,
    // ON-SET Phase 2: shoot logistics for the thread context strip.
    // Dates are nullable on Project (not locked at posting time); city
    // is required by the schema but wired nullable so the DTO can
    // survive a future optional-city migration without a wire break.
    shootStart: role.project.shootStart?.toISOString() ?? null,
    shootEnd: role.project.shootEnd?.toISOString() ?? null,
    shootMode: role.project.shootMode,
    shootDays: role.project.shootDays,
    projectCity: role.project.city ?? null,
  };
}

// ---------------------------------------------------------------------------
// Counterparty preview — depends on which side is viewing
// ---------------------------------------------------------------------------

export function toCounterpartyPreview(
  thread: ThreadWithEmbeds,
  viewer: "TALENT" | "PRODUCER",
): ThreadParticipantPreview {
  if (viewer === "TALENT") {
    // Producer is the counterparty. We don't carry producer logos yet,
    // so avatarUrl is null. Verified flag is the trust signal.
    return {
      profileId: thread.producerId,
      displayName: thread.producer.companyName,
      avatarUrl: null,
      role: "PRODUCER",
      verified: thread.producer.verified,
    };
  }
  return {
    profileId: thread.talentId,
    displayName: thread.talent.displayName,
    avatarUrl: pickPrimaryPhoto(thread.talent.mediaAssets ?? []),
    role: "TALENT",
    // Talent verified-state isn't a thing yet; reuse `false` until a
    // talent verification feature lands.
    verified: false,
    // UX phase B7
    ...(isGuardianManaged(thread.talent) && {
      guardianManaged: true as const,
      guardianName: thread.talent.guardianName ?? "",
    }),
  };
}

// ---------------------------------------------------------------------------
// Viewer context — who is reading, for per-viewer projection
// ---------------------------------------------------------------------------

export interface MessageViewer {
  readonly side: "TALENT" | "PRODUCER";
  readonly locale: SupportedLocale;
}

/**
 * The text of a message as THIS viewer should read it. USER bodies are
 * verbatim. SYSTEM lines carrying tokens are rendered for the viewer's side
 * and locale; SYSTEM rows without tokens get a neutral, side-agnostic line
 * (N-9) — the stored body was rendered for the recipient and names the
 * wrong actor for the other side. Update 5: a deleted message reads as the
 * "deleted" line in the viewer's language (English with no viewer), never
 * its text (which the delete moved out of `body` anyway).
 */
export function messageBodyFor(
  message: Pick<
    Message,
    "kind" | "body" | "systemEventType" | "systemParams"
  > & { deletedAt?: Date | null },
  viewer: MessageViewer | null,
): string {
  if (message.deletedAt) return DELETED_MESSAGE_BODY[viewer?.locale ?? "en"];
  if (message.kind !== "SYSTEM" || !viewer || !message.systemEventType) {
    return message.body;
  }
  const tokens = toSystemTokens(message.systemParams);
  if (!tokens) {
    return renderNeutralSystemMessageBody(
      message.systemEventType,
      viewer.locale,
    );
  }
  return renderSystemMessageBody(
    message.systemEventType,
    viewer.locale,
    tokens,
    viewer.side,
  );
}

// ---------------------------------------------------------------------------
// Thread → ThreadView
// ---------------------------------------------------------------------------

/**
 * QA 2026-11-02: a talent's block on the producer silences the thread in
 * both directions, whether or not the close write has landed yet.
 */
export function isBlocked(thread: ThreadWithEmbeds): boolean {
  return thread.talent.blockedProducers?.includes(thread.producerId) ?? false;
}

/** UX phase B2: the viewer's own pin; the other side's is never read. */
export function pinnedAtFor(
  thread: Pick<Thread, "talentPinnedAt" | "producerPinnedAt">,
  side: "TALENT" | "PRODUCER",
): Date | null {
  return side === "TALENT" ? thread.talentPinnedAt : thread.producerPinnedAt;
}

/**
 * Bookings and messages phase: who wrote the thread's last message, for the
 * inbox's "You · ". A USER message from the thread's talent is the TALENT
 * side; any other sender (the producer or a project team member) is the
 * PRODUCER side, as MessageView.fromSide. Null for a SYSTEM line, an empty
 * thread or a deleted sender.
 */
export function lastMessageSender(thread: ThreadWithEmbeds): {
  lastMessageFromId: string | null;
  lastMessageFromSide: "TALENT" | "PRODUCER" | null;
} {
  const last = thread.messages[0];
  if (!last || last.kind !== MessageKinds.User || last.fromId === null) {
    return { lastMessageFromId: null, lastMessageFromSide: null };
  }
  return {
    lastMessageFromId: last.fromId,
    lastMessageFromSide:
      last.fromId === thread.talent.user.id ? "TALENT" : "PRODUCER",
  };
}

export function toThreadView(
  thread: ThreadWithEmbeds,
  viewer: MessageViewer,
  unreadCount: number,
): ThreadView {
  const lastMessage = thread.messages[0] ?? null;
  const blocked = isBlocked(thread);
  const pinnedAt = pinnedAtFor(thread, viewer.side);
  return {
    id: thread.id,
    state: thread.closedAt === null && !blocked ? "OPEN" : "CLOSED",
    // Denormalized lifecycle column — read verbatim, never re-derived
    // (the listener is the single writer; see shared/enums
    // ConversationStatus for the state semantics).
    conversationStatus: thread.conversationStatus,
    closedAt: thread.closedAt?.toISOString() ?? null,
    // Round 4 simplification 02: derived, like `state`, from the block list
    // rather than stored. A blocked pair's threads are all closed (by the
    // block's transaction, or read CLOSED above until it lands), so "closed
    // because of a block" is "the talent has blocked this producer"; it
    // turns false the moment an unblock lands. The talent's only: the
    // producer never learns of the block.
    closedByBlock: viewer.side === "TALENT" && blocked,
    lastMessageAt: thread.lastMessageAt.toISOString(),
    unreadCount,
    lastMessageBody: lastMessage ? messageBodyFor(lastMessage, viewer) : null,
    lastMessageKind: lastMessage?.kind ?? null,
    ...lastMessageSender(thread),
    counterparty: toCounterpartyPreview(thread, viewer.side),
    context: toThreadContext(thread),
    pinned: pinnedAt !== null,
    pinnedAt: pinnedAt?.toISOString() ?? null,
  };
}

// ---------------------------------------------------------------------------
// Message → MessageView
// ---------------------------------------------------------------------------

export function toMessageView(
  message: MessageWithFromUser,
  viewer: MessageViewer | null = null,
  /** The reading user: their own messages carry their clientMessageId. */
  readerUserId: string | null = null,
  now: Date = new Date(),
): MessageView {
  // Update 5: a deleted message shows neither its text (see messageBodyFor),
  // nor the flag that text earned, nor what it replied to.
  const deleted = message.deletedAt !== null && message.deletedAt !== undefined;
  const editableUntil = editableUntilFor(message, readerUserId, now);
  return {
    id: message.id,
    threadId: message.threadId,
    kind: message.kind,
    body: messageBodyFor(message, viewer),
    fromId: message.fromId ?? null,
    fromDisplayName: senderDisplayName(message.from),
    fromSide: senderSide(message),
    fromProducerId: senderProducerId(message),
    flagged: deleted ? false : message.flagged,
    systemEventType: message.systemEventType ?? null,
    bookingId: message.bookingId ?? null,
    createdAt: message.createdAt.toISOString(),
    replyTo:
      message.replyTo && !deleted
        ? toMessageQuote(message.replyTo, viewer)
        : null,
    clientMessageId:
      readerUserId !== null && message.fromId === readerUserId
        ? (message.clientMessageId ?? null)
        : null,
    editedAt: message.editedAt?.toISOString() ?? null,
    deletedAt: message.deletedAt?.toISOString() ?? null,
    editableUntil: editableUntil?.toISOString() ?? null,
  };
}

// ---------------------------------------------------------------------------
// Edit window (Update 5)
// ---------------------------------------------------------------------------

/** When a message's edit window closes: sent time + the window. */
export function editWindowEnd(createdAt: Date): Date {
  return new Date(createdAt.getTime() + MESSAGE_EDIT_WINDOW_MINUTES * 60_000);
}

/**
 * The earliest sent time still editable at `now`: a message sent after it is
 * inside its window (the same rule as editWindowEnd(createdAt) > now).
 */
export function editableSentAfter(now: Date): Date {
  return new Date(now.getTime() - MESSAGE_EDIT_WINDOW_MINUTES * 60_000);
}

/**
 * A message a moderator hid (report "Hide the subject" redacts the body in
 * place) is never editable: an edit would put the hidden text back.
 */
export function isModerated(message: Pick<Message, "body">): boolean {
  return message.body === CONTACT_REDACTION_MARKER;
}

/**
 * Until when `readerUserId` can still edit this message: their own USER
 * message, not deleted and not moderated, while its window is open. Null
 * otherwise (and for everyone else's messages).
 */
export function editableUntilFor(
  message: Pick<Message, "kind" | "fromId" | "body" | "createdAt"> & {
    deletedAt?: Date | null;
  },
  readerUserId: string | null,
  now: Date,
): Date | null {
  if (readerUserId === null || message.fromId !== readerUserId) return null;
  if (message.kind !== MessageKinds.User || message.deletedAt) return null;
  if (isModerated(message)) return null;
  const end = editWindowEnd(message.createdAt);
  return end.getTime() > now.getTime() ? end : null;
}

// ---------------------------------------------------------------------------
// Reply quote (UX phase B2)
// ---------------------------------------------------------------------------

/**
 * The quote drawn above a reply: the target's CURRENT text as this viewer
 * reads it (a moderation redaction shows through), so the app needs no
 * second request.
 */
export function toMessageQuote(
  target: MessageQuoteSource,
  viewer: MessageViewer | null,
): MessageQuote {
  const role = target.from?.role;
  return {
    id: target.id,
    kind: target.kind,
    fromId: target.fromId ?? null,
    fromSide: role === "TALENT" || role === "PRODUCER" ? role : null,
    excerpt: quoteExcerpt(messageBodyFor(target, viewer)),
    deleted: target.deletedAt !== null && target.deletedAt !== undefined,
  };
}

/**
 * One line of at most MESSAGE_QUOTE_EXCERPT_MAX characters: whitespace runs
 * become one space, and a cut text ends in "…". Counted in code points, so
 * a cut never leaves half an emoji (a lone surrogate).
 */
export function quoteExcerpt(text: string): string {
  const chars = Array.from(text.replace(/\s+/g, " ").trim());
  if (chars.length <= MESSAGE_QUOTE_EXCERPT_MAX) return chars.join("");
  return chars.slice(0, MESSAGE_QUOTE_EXCERPT_MAX - 1).join("") + "…";
}
