import type {
  ApplicationStatus,
  Message,
  ProducerProfile,
  Project,
  Role,
  TalentProfile,
  Thread,
  User,
} from "@prisma/client";

import type {
  MessageView,
  ThreadContextPreview,
  ThreadParticipantPreview,
  ThreadView,
} from "@shared";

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
  messages: Pick<Message, "id" | "body" | "kind" | "createdAt">[];
};

// Single-thread read shape — extends the base embed with the application's
// lifecycle status. Only the `GET /threads/:id` path hydrates this (via the
// repository's threadDetailInclude); the inbox list path uses the base type
// and never pays for the extra column.
export type ThreadWithApplicationStatus = ThreadWithEmbeds & {
  application: ThreadWithEmbeds["application"] & { status: ApplicationStatus };
};

export type MessageWithFromUser = Message & {
  from:
    | (User & {
        talentProfile: { displayName: string } | null;
        producerProfile: { companyName: string } | null;
      })
    | null;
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
      displayName: thread.producer.companyName,
      avatarUrl: null,
      role: "PRODUCER",
      verified: thread.producer.verified,
    };
  }
  return {
    displayName: thread.talent.displayName,
    avatarUrl: pickPrimaryPhoto(thread.talent.mediaAssets ?? []),
    role: "TALENT",
    // Talent verified-state isn't a thing yet; reuse `false` until a
    // talent verification feature lands.
    verified: false,
  };
}

// ---------------------------------------------------------------------------
// Unread count derivation
// ---------------------------------------------------------------------------
// We compute unread by comparing the thread's lastMessageAt against
// the viewer's `*LastReadAt`. This is approximate (exact unread count
// requires a per-message comparison) but the inbox only needs an
// is-there-anything-unread signal — when the user opens the thread we
// flip readAt to NOW and the count zeroes out.
//
// For an exact count we'd hit Message.count(threadId, createdAt>readAt)
// per row, which is N+1. The approximation: 0 if lastMessageAt <=
// readAt, otherwise the count from a single `_count` aggregation we
// embed via prisma's `_count` filter in the repository.

export function computeUnreadCount(
  thread: ThreadWithEmbeds & { _count?: { messages: number } },
  viewer: "TALENT" | "PRODUCER",
): number {
  const readAt =
    viewer === "TALENT" ? thread.talentLastReadAt : thread.producerLastReadAt;

  // If no _count was loaded, fall back to a binary "1 or 0" signal —
  // the inbox row will still correctly highlight as unread; only the
  // numeric badge is approximate. Repository should always include
  // _count.messages with the createdAt filter.
  if (!thread._count) {
    if (!readAt) return thread.lastMessageAt ? 1 : 0;
    return thread.lastMessageAt > readAt ? 1 : 0;
  }
  return thread._count.messages;
}

// ---------------------------------------------------------------------------
// Thread → ThreadView
// ---------------------------------------------------------------------------

export function toThreadView(
  thread: ThreadWithEmbeds & { _count?: { messages: number } },
  viewer: "TALENT" | "PRODUCER",
): ThreadView {
  const lastMessage = thread.messages[0] ?? null;
  return {
    id: thread.id,
    state: thread.closedAt === null ? "OPEN" : "CLOSED",
    // Denormalized lifecycle column — read verbatim, never re-derived
    // (the listener is the single writer; see shared/enums
    // ConversationStatus for the state semantics).
    conversationStatus: thread.conversationStatus,
    closedAt: thread.closedAt?.toISOString() ?? null,
    lastMessageAt: thread.lastMessageAt.toISOString(),
    unreadCount: computeUnreadCount(thread, viewer),
    lastMessageBody: lastMessage?.body ?? null,
    lastMessageKind: lastMessage?.kind ?? null,
    counterparty: toCounterpartyPreview(thread, viewer),
    context: toThreadContext(thread),
  };
}

// ---------------------------------------------------------------------------
// Message → MessageView
// ---------------------------------------------------------------------------

export function toMessageView(message: MessageWithFromUser): MessageView {
  return {
    id: message.id,
    threadId: message.threadId,
    kind: message.kind,
    body: message.body,
    fromId: message.fromId ?? null,
    fromDisplayName: senderDisplayName(message.from),
    flagged: message.flagged,
    systemEventType: message.systemEventType ?? null,
    bookingId: message.bookingId ?? null,
    createdAt: message.createdAt.toISOString(),
  };
}
