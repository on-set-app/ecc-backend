import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

import {
  Events,
  type ApplicationStatusChangedPayload,
  type BookingEventPayload,
} from '@shared';

import { PrismaService } from '../../infra/prisma/prisma.service';

import { MessagingService } from './messaging.service';
import {
  type SupportedLocale,
  coerceLocale,
  renderSystemMessageBody,
} from './messaging.system-templates';

// =============================================================================
// MessagingListener — Sprint 6 cross-cutting writer.
// -----------------------------------------------------------------------------
// Subscriptions:
//   application.shortlisted   → ensure thread exists (idempotent)
//   application.rejected      → close thread
//   application.withdrawn     → close thread
//   booking.issued            → append SYSTEM message to the thread
//   booking.accepted          → append SYSTEM message
//   booking.declined          → append SYSTEM message (with reason)
//   booking.cancelled         → append SYSTEM message (with reason)
//   booking.completed         → append SYSTEM message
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
      if (result.created) {
        // Seed the thread with a welcoming SYSTEM message so the talent
        // sees the conversation isn't empty when they tap in. Recipient
        // is the talent (the producer is the one who shortlisted, no
        // need to badge them with their own action).
        const locale = await this.lookupLocale(payload.talentUserId);
        const body = renderSystemMessageBody(
          'application.shortlisted',
          locale,
          {
            role: payload.roleTitle,
            project: payload.projectTitle,
            producer: payload.producerCompanyName,
          },
        );
        await this.messaging.appendSystemMessage({
          threadId: result.id,
          toId: payload.talentUserId,
          body,
          systemEventType: Events.ApplicationShortlisted,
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

  @OnEvent(Events.ApplicationRejected)
  async onApplicationRejected(
    payload: ApplicationStatusChangedPayload,
  ): Promise<void> {
    await this.closeThreadSafely(payload.applicationId, 'rejected');
  }

  @OnEvent(Events.ApplicationWithdrawn)
  async onApplicationWithdrawn(
    payload: ApplicationStatusChangedPayload,
  ): Promise<void> {
    await this.closeThreadSafely(payload.applicationId, 'withdrawn');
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
      const locale = await this.lookupLocale(payload.recipientUserId);
      const body = renderSystemMessageBody(eventName, locale, {
        role: payload.roleTitle,
        project: payload.projectTitle,
        producer: payload.producerCompanyName,
        talent: payload.talentDisplayName,
        reason: payload.reason,
      });
      await this.messaging.appendSystemMessage({
        threadId: thread.id,
        toId: payload.recipientUserId,
        body,
        systemEventType: eventName,
        bookingId: payload.bookingId,
      });
    } catch (err) {
      this.logger.error(
        `narrateBooking ${eventName} failed for application ${payload.applicationId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private async closeThreadSafely(
    applicationId: string,
    reason: 'rejected' | 'withdrawn',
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

  private async lookupLocale(userId: string): Promise<SupportedLocale> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { locale: true },
    });
    return coerceLocale(user?.locale);
  }
}
