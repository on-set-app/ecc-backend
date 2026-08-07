import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

import type {
  ApplicationStatusChangedPayload,
  BookingEventPayload,
  MessageCreatedPayload,
  InvitationCreatedPayload,
  NotificationSubjectType,
  NotificationType,
  RatingCreatedPayload,
  RoleMatchedPayload,
  SavedRoleDeadlinePayload,
  TapeRequestEventPayload,
  VerificationDecidedPayload,
} from '@shared';
import {
  Events,
  isVerificationTalentKind,
  NotificationSubjectTypes,
  NotificationTypes,
  type VerificationKind,
} from '@shared';

import { PrismaService } from '../../infra/prisma/prisma.service';
import { PushService } from '../push/push.service';

import { NotificationService } from './notification.service';
import {
  coerceLocale,
  renderNotification,
  type RenderTokens,
} from './notification.templates';

// =============================================================================
// NotificationListener — single subscriber for every domain event that
// surfaces in the notification feed.
// -----------------------------------------------------------------------------
// All handlers share the same shape:
//   1. Resolve recipient locale via PrismaService (cheap lookup on User)
//   2. Render title/body from notification.templates using the locale
//   3. Persist via NotificationService.record
//
// Errors inside a handler MUST NOT propagate — domain transactions have
// already committed by the time the event fires. We log + swallow so a
// bad render template can't break the original write.
//
// Push delivery (Expo) lands in Sprint 6 as an additional handler hooking
// the same events. For now this listener is the only consumer.
// =============================================================================

@Injectable()
export class NotificationListener {
  private readonly logger = new Logger(NotificationListener.name);

  constructor(
    private readonly notifications: NotificationService,
    private readonly prisma: PrismaService,
    private readonly push: PushService,
  ) {}

  // ---------------------------------------------------------------------------
  // Application events
  // ---------------------------------------------------------------------------

  @OnEvent(Events.ApplicationShortlisted)
  async onShortlisted(payload: ApplicationStatusChangedPayload): Promise<void> {
    await this.materializeApplication(
      NotificationTypes.ApplicationShortlisted,
      payload,
    );
  }

  @OnEvent(Events.ApplicationRejected)
  async onApplicationRejected(
    payload: ApplicationStatusChangedPayload,
  ): Promise<void> {
    await this.materializeApplication(
      NotificationTypes.ApplicationRejected,
      payload,
    );
  }

  @OnEvent(Events.ApplicationWithdrawn)
  async onApplicationWithdrawn(
    payload: ApplicationStatusChangedPayload,
  ): Promise<void> {
    await this.materializeApplication(
      NotificationTypes.ApplicationWithdrawn,
      payload,
    );
  }

  // ---------------------------------------------------------------------------
  // Booking events
  // ---------------------------------------------------------------------------

  @OnEvent(Events.BookingIssued)
  async onBookingIssued(payload: BookingEventPayload): Promise<void> {
    await this.materializeBooking(NotificationTypes.BookingIssued, payload);
  }

  @OnEvent(Events.BookingAccepted)
  async onBookingAccepted(payload: BookingEventPayload): Promise<void> {
    await this.materializeBooking(NotificationTypes.BookingAccepted, payload);
  }

  @OnEvent(Events.BookingDeclined)
  async onBookingDeclined(payload: BookingEventPayload): Promise<void> {
    await this.materializeBooking(NotificationTypes.BookingDeclined, payload);
  }

  @OnEvent(Events.BookingCancelled)
  async onBookingCancelled(payload: BookingEventPayload): Promise<void> {
    await this.materializeBooking(NotificationTypes.BookingCancelled, payload);
  }

  @OnEvent(Events.BookingCompleted)
  async onBookingCompleted(payload: BookingEventPayload): Promise<void> {
    await this.materializeBooking(NotificationTypes.BookingCompleted, payload);
  }

  // ---------------------------------------------------------------------------
  // Messaging events (Sprint 6)
  // ---------------------------------------------------------------------------

  @OnEvent(Events.MessageCreated)
  async onMessageCreated(payload: MessageCreatedPayload): Promise<void> {
    // We treat the {talent} token as a generic "sender" — the existing
    // template uses {talent} for both directions because the recipient
    // already knows which thread/role they're looking at, and the
    // sender's display name (talent or producer) is the meaningful
    // signal in the row.
    await this.materialize({
      type: NotificationTypes.MessageReceived,
      recipientUserId: payload.recipientUserId,
      tokens: {
        talent: payload.senderDisplayName,
        role: payload.roleTitle,
        project: payload.projectTitle,
      },
      subjectType: NotificationSubjectTypes.Thread,
      subjectId: payload.threadId,
      actionRoute: `/threads/${payload.threadId}`,
    });
  }

  // ---------------------------------------------------------------------------
  // Role-match alerts (Sprint 10)
  // ---------------------------------------------------------------------------

  @OnEvent(Events.RoleMatched)
  async onRoleMatched(payload: RoleMatchedPayload): Promise<void> {
    await this.materialize({
      type: NotificationTypes.RoleMatched,
      recipientUserId: payload.recipientUserId,
      tokens: {
        producer: payload.producerCompanyName,
        role: payload.roleTitle,
        project: payload.projectTitle,
      },
      subjectType: NotificationSubjectTypes.Application,
      subjectId: payload.roleId,
      actionRoute: `/roles/${payload.roleId}`,
    });
  }

  // ---------------------------------------------------------------------------
  // Invitation events (Sprint 10)
  // ---------------------------------------------------------------------------

  @OnEvent(Events.InvitationCreated)
  async onInvitationCreated(payload: InvitationCreatedPayload): Promise<void> {
    await this.materialize({
      type: NotificationTypes.InviteReceived,
      recipientUserId: payload.recipientUserId,
      tokens: {
        producer: payload.producerCompanyName,
        role: payload.roleTitle,
        project: payload.projectTitle,
      },
      subjectType: NotificationSubjectTypes.Invitation,
      subjectId: payload.invitationId,
      // Deep-link to the role — the talent applies from there, which
      // implicitly accepts the invitation.
      actionRoute: `/roles/${payload.roleId}`,
    });
  }

  // ---------------------------------------------------------------------------
  // Self-tape request events (Sprint 11)
  // ---------------------------------------------------------------------------
  // All four land on the application detail screen — it exists on both
  // sides and embeds the tape-request state, so one consistent deep link
  // beats per-side routes.

  @OnEvent(Events.TapeRequestCreated)
  async onTapeRequestCreated(payload: TapeRequestEventPayload): Promise<void> {
    await this.materializeTapeRequest(NotificationTypes.TapeRequested, payload);
  }

  @OnEvent(Events.TapeRequestSubmitted)
  async onTapeRequestSubmitted(payload: TapeRequestEventPayload): Promise<void> {
    await this.materializeTapeRequest(NotificationTypes.TapeSubmitted, payload);
  }

  @OnEvent(Events.TapeRequestDeclined)
  async onTapeRequestDeclined(payload: TapeRequestEventPayload): Promise<void> {
    await this.materializeTapeRequest(NotificationTypes.TapeDeclined, payload);
  }

  @OnEvent(Events.TapeRequestCancelled)
  async onTapeRequestCancelled(payload: TapeRequestEventPayload): Promise<void> {
    await this.materializeTapeRequest(NotificationTypes.TapeCancelled, payload);
  }

  // ---------------------------------------------------------------------------
  // Rating events (Sprint 10)
  // ---------------------------------------------------------------------------

  @OnEvent(Events.RatingCreated)
  async onRatingCreated(payload: RatingCreatedPayload): Promise<void> {
    // Same {talent}-as-generic-sender convention as MessageReceived: the
    // token renders the RATER's display name whichever side they are.
    await this.materialize({
      type: NotificationTypes.ReviewReceived,
      recipientUserId: payload.recipientUserId,
      tokens: {
        talent: payload.raterDisplayName,
        role: payload.roleTitle,
        project: payload.projectTitle,
      },
      subjectType: NotificationSubjectTypes.Review,
      subjectId: payload.ratingId,
      actionRoute: `/bookings/${payload.bookingId}`,
    });
  }

  // ---------------------------------------------------------------------------
  // Materialization helpers
  // ---------------------------------------------------------------------------

  private async materializeApplication(
    type: NotificationType,
    payload: ApplicationStatusChangedPayload,
  ): Promise<void> {
    const tokens: RenderTokens = {
      role: payload.roleTitle,
      project: payload.projectTitle,
      producer: payload.producerCompanyName,
    };
    await this.materialize({
      type,
      recipientUserId: payload.recipientUserId,
      tokens,
      subjectType: NotificationSubjectTypes.Application,
      subjectId: payload.applicationId,
      actionRoute: this.applicationActionRoute(type, payload.applicationId),
    });
  }

  // --- Verification decisions (ON-SET Phase 6) -----------------------------

  @OnEvent(Events.VerificationApproved)
  async onVerificationApproved(payload: VerificationDecidedPayload): Promise<void> {
    await this.materializeVerification(
      NotificationTypes.VerificationApproved,
      payload,
    );
  }

  @OnEvent(Events.VerificationRejected)
  async onVerificationRejected(payload: VerificationDecidedPayload): Promise<void> {
    await this.materializeVerification(
      NotificationTypes.VerificationRejected,
      payload,
    );
  }

  private async materializeVerification(
    type: NotificationType,
    payload: VerificationDecidedPayload,
  ): Promise<void> {
    await this.materialize({
      type,
      recipientUserId: payload.recipientUserId,
      // Only `reason` is passed. `kind` is deliberately withheld: this row is
      // rendered on a lock screen, and "National ID rejected" tells whoever
      // is looking at the phone that this person submitted one.
      tokens: { reason: payload.reason },
      subjectType: NotificationSubjectTypes.Verification,
      subjectId: payload.verificationId,
      // Route by KIND, not by a fixed path. A producer whose Film Syndicate
      // licence was rejected must land on the producer form — sending them
      // to the talent identity screen would offer them a national-ID
      // capture they have no way to file.
      actionRoute: isVerificationTalentKind(payload.kind as VerificationKind)
        ? '/verify-identity'
        : '/verify-producer',
    });
  }

  // --- Saved-call deadline (ON-SET Phase 7) --------------------------------

  @OnEvent(Events.SavedRoleDeadline)
  async onSavedRoleDeadline(payload: SavedRoleDeadlinePayload): Promise<void> {
    await this.materialize({
      type: NotificationTypes.SavedRoleDeadline,
      recipientUserId: payload.recipientUserId,
      tokens: { role: payload.roleTitle, project: payload.projectTitle },
      // Subject is the ROLE, not the SavedRole row. If the talent unsaves
      // and the row is deleted, this notification must still deep-link
      // somewhere real — a dangling reference to a deleted bookmark would
      // strand them on an error screen.
      subjectType: NotificationSubjectTypes.Role,
      subjectId: payload.roleId,
      actionRoute: `/roles/${payload.roleId}`,
    });
  }

  private async materializeTapeRequest(
    type: NotificationType,
    payload: TapeRequestEventPayload,
  ): Promise<void> {
    await this.materialize({
      type,
      recipientUserId: payload.recipientUserId,
      tokens: {
        role: payload.roleTitle,
        project: payload.projectTitle,
        producer: payload.producerCompanyName,
        talent: payload.talentDisplayName,
        reason: payload.reason,
      },
      subjectType: NotificationSubjectTypes.Application,
      subjectId: payload.applicationId,
      actionRoute: `/applications/${payload.applicationId}`,
    });
  }

  private async materializeBooking(
    type: NotificationType,
    payload: BookingEventPayload,
  ): Promise<void> {
    const tokens: RenderTokens = {
      role: payload.roleTitle,
      project: payload.projectTitle,
      producer: payload.producerCompanyName,
      talent: payload.talentDisplayName,
      reason: payload.reason,
    };
    // Prefer deep-linking straight into the conversation thread — the
    // thread now embeds the booking + application status, so it's the
    // single place both sides can see and act on a booking. Fall back to
    // the legacy app/booking routes only when no thread exists yet.
    const thread = await this.prisma.thread.findUnique({
      where: { applicationId: payload.applicationId },
      select: { id: true },
    });
    const actionRoute = thread
      ? `/threads/${thread.id}`
      : this.bookingActionRoute(type, payload);
    await this.materialize({
      type,
      recipientUserId: payload.recipientUserId,
      tokens,
      subjectType: NotificationSubjectTypes.Booking,
      subjectId: payload.bookingId,
      actionRoute,
    });
  }

  private async materialize(args: {
    type: NotificationType;
    recipientUserId: string;
    tokens: RenderTokens;
    // Derived from the shared enum rather than re-listed by hand — the
    // hand-written union that used to sit here had already drifted.
    subjectType: NotificationSubjectType;
    subjectId: string;
    actionRoute: string | null;
  }): Promise<void> {
    try {
      const locale = await this.lookupLocale(args.recipientUserId);
      const rendered = renderNotification(args.type, locale, args.tokens);
      await this.notifications.record({
        userId: args.recipientUserId,
        type: args.type,
        title: rendered.title,
        body: rendered.body,
        subjectType: args.subjectType,
        subjectId: args.subjectId,
        actionRoute: args.actionRoute,
      });
      // Sprint 7: fan out to every live device of the recipient. The
      // bell row above is the source of truth — push delivery is a
      // best-effort layer on top, errors are caught + logged inside
      // PushService and never propagate to break this materialize().
      await this.push.fanOut({
        recipientUserId: args.recipientUserId,
        title: rendered.title,
        body: rendered.body,
        actionRoute: args.actionRoute,
        subjectType: args.subjectType,
        subjectId: args.subjectId,
      });
    } catch (err) {
      // Swallow to keep notification failures from masquerading as the
      // original domain operation failing. Surface in logs for ops review.
      this.logger.error(
        `Failed to materialize ${args.type} notification for user ${args.recipientUserId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private async lookupLocale(userId: string): Promise<'en' | 'ar'> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { locale: true },
    });
    return coerceLocale(user?.locale);
  }

  // Deep-link routes are mobile route paths. They keep the listener
  // mobile-aware in one place — moving a route only requires a touch
  // here, not in every emitter.
  private applicationActionRoute(
    type: NotificationType,
    applicationId: string,
  ): string {
    // Talent's withdrawn → producer's perspective → projects/.../applications
    // Producer-facing (no specific path back to a single application yet)
    if (type === NotificationTypes.ApplicationWithdrawn) {
      return `/applications/${applicationId}`;
    }
    // Talent perspective → "my applications" tab
    return '/(tabs)/applications';
  }

  private bookingActionRoute(
    type: NotificationType,
    payload: BookingEventPayload,
  ): string {
    if (
      type === NotificationTypes.BookingAccepted ||
      type === NotificationTypes.BookingDeclined
    ) {
      // Producer side — drill into application detail to see the booking
      return `/applications/${payload.applicationId}`;
    }
    // Talent side — drill into the booking
    return `/bookings/${payload.bookingId}`;
  }
}
