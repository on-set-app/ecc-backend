import { Injectable } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";

import type {
  ApplicationStatusChangedPayload,
  BookingEventPayload,
  MessageCreatedPayload,
  InvitationCreatedPayload,
  NotificationType,
  ProducerVerificationExpiryPayload,
  ProjectDatesChangedPayload,
  RatingCreatedPayload,
  ReferralSeatEarnedPayload,
  RatingReminderPayload,
  RoleMatchedPayload,
  SavedRoleDeadlinePayload,
  ShootEventPayload,
  TalentUnavailablePayload,
  TapeRequestEventPayload,
  VerificationDecidedPayload,
} from "@shared";
import {
  Events,
  isVerificationTalentKind,
  NotificationSubjectTypes,
  NotificationTypes,
  REFERRAL_INVITE_FRIENDS_ROUTE,
  type VerificationKind,
} from "@shared";

import { PrismaService } from "../../infra/prisma/prisma.service";
import {
  NotificationSender,
  type SendNotificationArgs,
} from "./notification.sender";
import type { RenderTokens } from "./notification.templates";

/** Mobile routes for verification rows (kept as-is for older builds). */
const PRODUCER_VERIFY_ROUTE = "/verify-producer";
const TALENT_VERIFY_ROUTE = "/verify-identity";

// =============================================================================
// NotificationListener — single subscriber for every domain event that
// surfaces in the notification feed.
// -----------------------------------------------------------------------------
// All handlers share the same shape:
//   1. Map the event payload to a type + template tokens + deep link
//   2. Hand it to NotificationSender, which renders, stores (with the
//      tokens, for read-time re-rendering) and pushes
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
  constructor(
    private readonly sender: NotificationSender,
    private readonly prisma: PrismaService,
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

  // Decision G: a live project's shoot dates moved — every live applicant
  // gets one row linking to their application. Round 4 C1: sent as one batch
  // so the pushes share one token lookup and one grouped badge count.
  @OnEvent(Events.ProjectDatesChanged)
  async onProjectDatesChanged(
    payload: ProjectDatesChangedPayload,
  ): Promise<void> {
    await this.sender.sendMany(
      payload.recipients.map((recipient) => ({
        type: NotificationTypes.ProjectDatesChanged,
        recipientUserId: recipient.userId,
        tokens: {
          project: payload.projectTitle,
          producer: payload.producerCompanyName,
        },
        subjectType: NotificationSubjectTypes.Application,
        subjectId: recipient.applicationId,
        actionRoute: `/applications/${recipient.applicationId}`,
      })),
    );
  }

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
  async onTapeRequestSubmitted(
    payload: TapeRequestEventPayload,
  ): Promise<void> {
    await this.materializeTapeRequest(NotificationTypes.TapeSubmitted, payload);
  }

  @OnEvent(Events.TapeRequestDeclined)
  async onTapeRequestDeclined(payload: TapeRequestEventPayload): Promise<void> {
    await this.materializeTapeRequest(NotificationTypes.TapeDeclined, payload);
  }

  @OnEvent(Events.TapeRequestCancelled)
  async onTapeRequestCancelled(
    payload: TapeRequestEventPayload,
  ): Promise<void> {
    await this.materializeTapeRequest(NotificationTypes.TapeCancelled, payload);
  }

  // ---------------------------------------------------------------------------
  // Talent unavailable (round 4 set 3)
  // ---------------------------------------------------------------------------
  // A talent's block withdrew or declined something on the producer's
  // projects: one neutral row per project, sent as one batch. The per-item
  // notices those changes would normally send are never emitted.
  // Simplification 02: in the same batch, one neutral
  // PRODUCER_BOOKING_CANCELLED per booking the block cancelled (its project
  // is not in `projects`, so no project gets both).

  @OnEvent(Events.TalentUnavailable)
  async onTalentUnavailable(payload: TalentUnavailablePayload): Promise<void> {
    await this.sender.sendMany([
      ...payload.cancelledBookings.map((booking) => ({
        type: NotificationTypes.ProducerBookingCancelled,
        recipientUserId: payload.recipientUserId,
        tokens: {
          talent: payload.talentDisplayName,
          role: booking.roleTitle,
          project: booking.projectTitle,
        },
        subjectType: NotificationSubjectTypes.Booking,
        subjectId: booking.bookingId,
        // The producer-side booking route (as BOOKING_ACCEPTED / DECLINED).
        actionRoute: `/applications/${booking.applicationId}`,
      })),
      ...payload.projects.map((project) => ({
        type: NotificationTypes.TalentUnavailable,
        recipientUserId: payload.recipientUserId,
        tokens: {
          talent: payload.talentDisplayName,
          project: project.projectTitle,
        },
        subjectType: NotificationSubjectTypes.Project,
        subjectId: project.projectId,
        actionRoute: `/projects/${project.projectId}`,
      })),
    ]);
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
  async onVerificationApproved(
    payload: VerificationDecidedPayload,
  ): Promise<void> {
    await this.materializeVerification(
      NotificationTypes.VerificationApproved,
      payload,
    );
  }

  @OnEvent(Events.VerificationRejected)
  async onVerificationRejected(
    payload: VerificationDecidedPayload,
  ): Promise<void> {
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
      tokens: {
        reason: payload.reason,
        ...(payload.incomplete ? { incomplete: "1" } : {}),
        ...(payload.incomplete && payload.renewal ? { renewal: "1" } : {}),
      },
      subjectType: NotificationSubjectTypes.Verification,
      subjectId: payload.verificationId,
      // Route by WHO FILED IT, not by a fixed path. A producer whose Film
      // Syndicate licence was rejected must land on the producer form —
      // sending them to the talent identity screen would offer them a
      // national-ID capture they have no way to file. Since round 4 set 2 an
      // individual producer files NATIONAL_ID too, so the kind alone no
      // longer says whose screen it is; it is only the fallback.
      actionRoute: this.verificationActionRoute(payload),
    });
  }

  private verificationActionRoute(payload: VerificationDecidedPayload): string {
    if (payload.filedAs === "PRODUCER") return PRODUCER_VERIFY_ROUTE;
    if (payload.filedAs === "TALENT") return TALENT_VERIFY_ROUTE;
    return isVerificationTalentKind(payload.kind as VerificationKind)
      ? TALENT_VERIFY_ROUTE
      : PRODUCER_VERIFY_ROUTE;
  }

  // --- Producer verification expiry (round 4 set 2) ------------------------
  // Written by the expiry cron. Subject is the producer profile: the case is
  // several verification rows, and the app opens the status page anyway.

  @OnEvent(Events.ProducerVerificationExpiring)
  async onProducerVerificationExpiring(
    payload: ProducerVerificationExpiryPayload,
  ): Promise<void> {
    await this.materialize({
      type: NotificationTypes.ProducerVerificationExpiring,
      recipientUserId: payload.recipientUserId,
      tokens: { days: String(payload.daysLeft) },
      subjectType: NotificationSubjectTypes.Profile,
      subjectId: payload.producerId,
      actionRoute: PRODUCER_VERIFY_ROUTE,
    });
  }

  @OnEvent(Events.ProducerVerificationExpired)
  async onProducerVerificationExpired(
    payload: ProducerVerificationExpiryPayload,
  ): Promise<void> {
    await this.materialize({
      type: NotificationTypes.ProducerVerificationExpired,
      recipientUserId: payload.recipientUserId,
      tokens: {},
      subjectType: NotificationSubjectTypes.Profile,
      subjectId: payload.producerId,
      actionRoute: PRODUCER_VERIFY_ROUTE,
    });
  }

  // --- Talent referral program -------------------------------------------
  // An invitee was ID-verified and the inviter got a seat back. Subject is
  // the inviter's own profile (an existing subject type, so old builds parse
  // the row); the route opens Invite friends on the row and the push, and the
  // push data also carries the type. Old builds show it generically.

  @OnEvent(Events.ReferralSeatEarned)
  async onReferralSeatEarned(
    payload: ReferralSeatEarnedPayload,
  ): Promise<void> {
    await this.materialize({
      type: NotificationTypes.ReferralSeatEarned,
      recipientUserId: payload.recipientUserId,
      tokens: { seatsLeft: String(payload.seatsLeft) },
      subjectType: NotificationSubjectTypes.Profile,
      subjectId: payload.talentProfileId ?? payload.recipientUserId,
      actionRoute: REFERRAL_INVITE_FRIENDS_ROUTE,
      data: {
        type: NotificationTypes.ReferralSeatEarned,
        seatsLeft: payload.seatsLeft,
      },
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

  // --- Scheduled notifications (ON-SET Phase 8) ----------------------------
  // These three are the only notifications nobody triggered, which is exactly
  // why they route through the same materialize() as everything else: one
  // place decides the locale, the copy and the delivery tier.

  @OnEvent(Events.ShootReminder)
  async onShootReminder(payload: ShootEventPayload): Promise<void> {
    await this.materialize({
      type: NotificationTypes.ShootReminder,
      recipientUserId: payload.recipientUserId,
      tokens: {
        role: payload.roleTitle,
        project: payload.projectTitle,
        producer: payload.producerCompanyName,
        // Rendered from the constant rather than written into the copy, so
        // changing the lead time cannot leave the message saying "2 days"
        // while the sweep fires at three.
        days: String(payload.leadDays),
      },
      subjectType: NotificationSubjectTypes.Booking,
      subjectId: payload.bookingId,
      actionRoute: `/bookings/${payload.bookingId}`,
    });
  }

  @OnEvent(Events.ShootToday)
  async onShootToday(payload: ShootEventPayload): Promise<void> {
    await this.materialize({
      type: NotificationTypes.ShootToday,
      recipientUserId: payload.recipientUserId,
      tokens: {
        role: payload.roleTitle,
        project: payload.projectTitle,
        producer: payload.producerCompanyName,
        city: payload.city,
        // Empty rather than absent when the producer left it blank: the
        // template picks its variant on truthiness, and an empty string
        // correctly selects the city-naming body.
        address: payload.addressLine ?? "",
      },
      subjectType: NotificationSubjectTypes.Booking,
      subjectId: payload.bookingId,
      actionRoute: `/bookings/${payload.bookingId}`,
    });
  }

  @OnEvent(Events.RatingReminder)
  async onRatingReminder(payload: RatingReminderPayload): Promise<void> {
    await this.materialize({
      type: NotificationTypes.RatingReminder,
      recipientUserId: payload.recipientUserId,
      tokens: {
        role: payload.roleTitle,
        project: payload.projectTitle,
        producer: payload.producerCompanyName,
      },
      subjectType: NotificationSubjectTypes.Booking,
      subjectId: payload.bookingId,
      // Straight to the booking, where the rating form lives. A nudge that
      // lands on a list and asks the user to find the right row is a nudge
      // that gets dismissed.
      actionRoute: `/bookings/${payload.bookingId}`,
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

  private materialize(args: SendNotificationArgs): Promise<void> {
    return this.sender.send(args);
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
    return "/(tabs)/applications";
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
