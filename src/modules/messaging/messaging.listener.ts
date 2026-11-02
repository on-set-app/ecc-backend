import { Injectable, Logger } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";

import {
  ConversationStatuses,
  Events,
  type ApplicationStatusChangedPayload,
  type BookingEventPayload,
  type TalentBlockedProducerPayload,
  type TapeRequestEventPayload,
} from "@shared";

import { PrismaService } from "../../infra/prisma/prisma.service";

import { MessagingService } from "./messaging.service";
import {
  CONTACT_REVEALED_KEY,
  type SupportedLocale,
  type SystemAudience,
  type SystemTokens,
  coerceLocale,
  renderSystemMessageBody,
} from "./messaging.system-templates";

// =============================================================================
// MessagingListener — Sprint 6 cross-cutting writer.
// -----------------------------------------------------------------------------
// Subscriptions (narration + ON-SET Phase 2 conversation-status writes —
// this listener is the ONLY writer of Thread.conversationStatus):
//   application.shortlisted   → ensure thread exists (idempotent)
//   application.rejected      → close thread (→ ARCHIVED)
//   application.withdrawn     → close thread (→ ARCHIVED)
//   booking.issued            → append SYSTEM message to the thread
//   booking.accepted          → append SYSTEM message · → CONFIRMED ·
//                               append contact.revealed SYSTEM message
//   booking.declined          → append SYSTEM message (with reason) ·
//                               → PENDING (only while the thread is open —
//                               redaction resumes)
//   booking.cancelled         → append SYSTEM message (with reason) ·
//                               → ARCHIVED + close
//   booking.completed         → append SYSTEM message · → ARCHIVED + close
//
// All handlers swallow + log errors so a malformed payload or template
// can't break the original domain transaction (which has already
// committed by the time the event fires). Same pattern as
// NotificationListener.
//
// Recipient resolution for SYSTEM messages: the OTHER side of the
// thread relative to the actor of the event. Booking events are
// fundamentally producer-actions when ISSUED/CANCELLED/COMPLETED
// (notify talent) and talent-actions when ACCEPTED/DECLINED (notify
// producer). The payload's `recipientUserId` already encodes this
// correctly (set by BookingService at emit time).
// =============================================================================

@Injectable()
export class MessagingListener {
  private readonly logger = new Logger(MessagingListener.name);

  constructor(
    private readonly messaging: MessagingService,
    private readonly prisma: PrismaService,
  ) {}

  // ---------------------------------------------------------------------------
  // Application events — thread lifecycle
  // ---------------------------------------------------------------------------

  @OnEvent(Events.ApplicationShortlisted)
  async onShortlisted(payload: ApplicationStatusChangedPayload): Promise<void> {
    try {
      const result = await this.messaging.ensureThreadForApplication({
        applicationId: payload.applicationId,
        talentId: payload.talentId,
        producerId: payload.producerId,
      });
      // null: the talent has blocked this producer — no conversation.
      if (result?.created) {
        // Seed the thread with a welcoming SYSTEM message so the talent
        // sees the conversation isn't empty when they tap in. Recipient
        // is the talent (the producer is the one who shortlisted, no
        // need to badge them with their own action).
        await this.narrate({
          threadId: result.id,
          eventKey: Events.ApplicationShortlisted,
          recipientUserId: payload.talentUserId,
          talentUserId: payload.talentUserId,
          tokens: {
            role: payload.roleTitle,
            project: payload.projectTitle,
            producer: payload.producerCompanyName,
            talent: payload.talentDisplayName,
          },
        });
      }
    } catch (err) {
      this.logger.error(
        `onShortlisted failed for application ${payload.applicationId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  // QA 2026-11-02: a block closes every thread between the two parties.
  @OnEvent(Events.TalentBlockedProducer)
  async onTalentBlockedProducer(
    payload: TalentBlockedProducerPayload,
  ): Promise<void> {
    try {
      await this.messaging.closeThreadsBetween(
        payload.talentId,
        payload.producerId,
      );
    } catch (err) {
      this.logger.error(
        `closeThreadsBetween failed for talent ${payload.talentId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  @OnEvent(Events.ApplicationRejected)
  async onApplicationRejected(
    payload: ApplicationStatusChangedPayload,
  ): Promise<void> {
    await this.closeThreadSafely(payload.applicationId, "rejected");
  }

  @OnEvent(Events.ApplicationWithdrawn)
  async onApplicationWithdrawn(
    payload: ApplicationStatusChangedPayload,
  ): Promise<void> {
    await this.closeThreadSafely(payload.applicationId, "withdrawn");
  }

  // ---------------------------------------------------------------------------
  // Booking events — system message narration inside the thread
  // ---------------------------------------------------------------------------

  @OnEvent(Events.BookingIssued)
  async onBookingIssued(payload: BookingEventPayload): Promise<void> {
    await this.narrateBooking(Events.BookingIssued, payload);
  }

  @OnEvent(Events.BookingAccepted)
  async onBookingAccepted(payload: BookingEventPayload): Promise<void> {
    await this.narrateBooking(Events.BookingAccepted, payload);
  }

  @OnEvent(Events.BookingDeclined)
  async onBookingDeclined(payload: BookingEventPayload): Promise<void> {
    await this.narrateBooking(Events.BookingDeclined, payload);
  }

  @OnEvent(Events.BookingCancelled)
  async onBookingCancelled(payload: BookingEventPayload): Promise<void> {
    await this.narrateBooking(Events.BookingCancelled, payload);
  }

  @OnEvent(Events.BookingCompleted)
  async onBookingCompleted(payload: BookingEventPayload): Promise<void> {
    await this.narrateBooking(Events.BookingCompleted, payload);
  }

  // ---------------------------------------------------------------------------
  // Self-tape request events (ON-SET Phase 9) — narration only.
  // -----------------------------------------------------------------------------
  // A tape request has always been a thing that happened between these two
  // people; it just happened somewhere the conversation could not see, so a
  // talent opening the thread found no trace of the ask they were answering.
  //
  // Narration ONLY: no conversation-status transition. Tape requests do not
  // move the redaction gate — that belongs to bookings, and a tape request
  // is not a commitment.
  // ---------------------------------------------------------------------------

  @OnEvent(Events.TapeRequestCreated)
  async onTapeRequestCreated(payload: TapeRequestEventPayload): Promise<void> {
    await this.narrateTapeRequest(Events.TapeRequestCreated, payload);
  }

  @OnEvent(Events.TapeRequestSubmitted)
  async onTapeRequestSubmitted(
    payload: TapeRequestEventPayload,
  ): Promise<void> {
    await this.narrateTapeRequest(Events.TapeRequestSubmitted, payload);
  }

  @OnEvent(Events.TapeRequestDeclined)
  async onTapeRequestDeclined(payload: TapeRequestEventPayload): Promise<void> {
    await this.narrateTapeRequest(Events.TapeRequestDeclined, payload);
  }

  @OnEvent(Events.TapeRequestCancelled)
  async onTapeRequestCancelled(
    payload: TapeRequestEventPayload,
  ): Promise<void> {
    await this.narrateTapeRequest(Events.TapeRequestCancelled, payload);
  }

  private async narrateTapeRequest(
    eventName:
      | typeof Events.TapeRequestCreated
      | typeof Events.TapeRequestSubmitted
      | typeof Events.TapeRequestDeclined
      | typeof Events.TapeRequestCancelled,
    payload: TapeRequestEventPayload,
  ): Promise<void> {
    try {
      const thread = await this.prisma.thread.findUnique({
        where: { applicationId: payload.applicationId },
        select: { id: true, talent: { select: { userId: true } } },
      });
      // No thread is ordinary here, not a warning: a producer can request a
      // tape from an applicant they have not shortlisted, and the thread is
      // created by shortlisting.
      if (!thread) return;

      await this.narrate({
        threadId: thread.id,
        eventKey: eventName,
        recipientUserId: payload.recipientUserId,
        talentUserId: thread.talent.userId,
        tokens: {
          role: payload.roleTitle,
          project: payload.projectTitle,
          producer: payload.producerCompanyName,
          talent: payload.talentDisplayName,
          reason: payload.reason,
        },
      });
    } catch (err) {
      this.logger.error(
        `narrateTapeRequest ${eventName} failed for application ${payload.applicationId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  private async narrateBooking(
    eventName:
      | typeof Events.BookingIssued
      | typeof Events.BookingAccepted
      | typeof Events.BookingDeclined
      | typeof Events.BookingCancelled
      | typeof Events.BookingCompleted,
    payload: BookingEventPayload,
  ): Promise<void> {
    try {
      // Find the thread for this application. If no thread exists
      // (shouldn't happen — the booking implies the application was
      // shortlisted), skip silently rather than throw.
      const thread = await this.prisma.thread.findUnique({
        where: { applicationId: payload.applicationId },
        select: { id: true, talent: { select: { userId: true } } },
      });
      if (!thread) {
        this.logger.warn(
          `narrateBooking: no thread for application ${payload.applicationId} (event=${eventName}). Skipping.`,
        );
        return;
      }
      // SYSTEM messages bump the unread badge on the recipient's side.
      // Talent receives narration of producer-driven events
      // (issued/cancelled/completed). Producer receives narration of
      // talent-driven events (accepted/declined). We use the payload's
      // recipientUserId which BookingService already resolved.
      const tokens = bookingTokens(payload);
      // The cosmetic narration and the correctness-critical status
      // transition fail INDEPENDENTLY: a transient error on the
      // narration append must never drop the transition (the status is
      // never re-derived at read time, so a dropped write would be
      // permanent, invisible drift on the redaction gate).
      try {
        await this.narrate({
          threadId: thread.id,
          eventKey: eventName,
          recipientUserId: payload.recipientUserId,
          talentUserId: thread.talent.userId,
          tokens,
          bookingId: payload.bookingId,
        });
      } catch (err) {
        this.logger.error(
          `narrateBooking ${eventName} narration failed for application ${payload.applicationId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
      try {
        await this.applyConversationTransition(
          eventName,
          payload,
          thread.id,
          thread.talent.userId,
        );
      } catch (err) {
        this.logger.error(
          `narrateBooking ${eventName} status transition failed for application ${payload.applicationId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    } catch (err) {
      this.logger.error(
        `narrateBooking ${eventName} failed for application ${payload.applicationId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * ON-SET Phase 2 — the single table of truth for how booking events
   * move Thread.conversationStatus (invariants enforced by
   * MessagingService.setConversationStatus, never re-derived at read
   * time):
   *
   *   accepted  → CONFIRMED, then a second `contact.revealed` SYSTEM
   *               message (same recipient + locale as the narration)
   *               telling both parties the redaction gate dropped. The
   *               notice is GATED on the transition actually applying —
   *               a closed thread must never carry a "share your
   *               numbers here" bubble it can't act on.
   *   declined  → PENDING — redaction resumes. The service refuses the
   *               transition when the thread is already closed, so a
   *               late decline can never resurrect an archived thread.
   *   cancelled → ARCHIVED + close, but ONLY when the thread is
   *               currently CONFIRMED (cancel-after-accept: messages
   *               sent while CONFIRMED carry raw contact details, so
   *               the thread goes read-only). Cancel-from-ISSUED is the
   *               booking module's prescribed correct-and-reissue step
   *               — the thread stays open and PENDING, like a decline.
   *   completed → ARCHIVED + close: the engagement is over.
   *   issued    → reopens a booking-archived thread when the
   *               application is still SHORTLISTED (fresh offer after
   *               cancel-after-accept); otherwise no transition.
   */
  private async applyConversationTransition(
    eventName:
      | typeof Events.BookingIssued
      | typeof Events.BookingAccepted
      | typeof Events.BookingDeclined
      | typeof Events.BookingCancelled
      | typeof Events.BookingCompleted,
    payload: BookingEventPayload,
    threadId: string,
    talentUserId: string,
  ): Promise<void> {
    switch (eventName) {
      case Events.BookingAccepted: {
        const applied = await this.messaging.setConversationStatus(
          payload.applicationId,
          ConversationStatuses.Confirmed,
        );
        // Refused transition (thread already closed — e.g. the talent
        // withdrew while the offer was in flight): no reveal notice in
        // a chat neither side can type in.
        if (!applied) break;
        await this.narrate({
          threadId,
          eventKey: CONTACT_REVEALED_KEY,
          recipientUserId: payload.recipientUserId,
          talentUserId,
          tokens: { ...bookingTokens(payload), reason: undefined },
          bookingId: payload.bookingId,
        });
        break;
      }
      case Events.BookingDeclined:
        await this.messaging.setConversationStatus(
          payload.applicationId,
          ConversationStatuses.Pending,
        );
        break;
      case Events.BookingCancelled:
        // onlyIfConfirmed: archive is the cancel-after-accept penalty
        // only. Cancel-from-ISSUED keeps the thread open + PENDING so
        // the prescribed cancel-and-reissue flow keeps its chat.
        await this.messaging.setConversationStatus(
          payload.applicationId,
          ConversationStatuses.Archived,
          { close: true, onlyIfConfirmed: true },
        );
        break;
      case Events.BookingCompleted:
        await this.messaging.setConversationStatus(
          payload.applicationId,
          ConversationStatuses.Archived,
          { close: true },
        );
        break;
      default:
        // BookingIssued — a fresh offer reopens a booking-archived
        // thread while the application is still SHORTLISTED (the
        // service guard filters application-terminal closes).
        await this.messaging.reopenForNewOffer(payload.applicationId);
        break;
    }
  }

  private async closeThreadSafely(
    applicationId: string,
    reason: "rejected" | "withdrawn",
  ): Promise<void> {
    try {
      await this.messaging.closeThreadForApplication(applicationId);
    } catch (err) {
      this.logger.error(
        `closeThread (${reason}) failed for application ${applicationId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * Append one SYSTEM line. The tokens are stored with it so every read
   * re-renders the line for the viewer (their locale, their side); the body
   * written here is the fallback, rendered for the recipient.
   */
  private async narrate(args: {
    threadId: string;
    eventKey: string;
    recipientUserId: string;
    talentUserId: string;
    tokens: SystemTokens;
    bookingId?: string;
  }): Promise<void> {
    const audience: SystemAudience =
      args.recipientUserId === args.talentUserId ? "TALENT" : "PRODUCER";
    const locale = await this.lookupLocale(args.recipientUserId);
    const body = renderSystemMessageBody(
      args.eventKey,
      locale,
      args.tokens,
      audience,
    );
    await this.messaging.appendSystemMessage({
      threadId: args.threadId,
      toId: args.recipientUserId,
      body,
      systemEventType: args.eventKey,
      systemParams: { ...args.tokens },
      ...(args.bookingId ? { bookingId: args.bookingId } : {}),
    });
  }

  private async lookupLocale(userId: string): Promise<SupportedLocale> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { locale: true },
    });
    return coerceLocale(user?.locale);
  }
}

function bookingTokens(payload: BookingEventPayload): SystemTokens {
  return {
    role: payload.roleTitle,
    project: payload.projectTitle,
    producer: payload.producerCompanyName,
    talent: payload.talentDisplayName,
    reason: payload.reason,
  };
}
