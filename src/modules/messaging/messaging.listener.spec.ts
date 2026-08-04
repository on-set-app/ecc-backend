import type { ApplicationStatusChangedPayload, BookingEventPayload } from '@shared';

import type { PrismaService } from '../../infra/prisma/prisma.service';

import { MessagingListener } from './messaging.listener';
import type { MessagingService } from './messaging.service';

// =============================================================================
// MessagingListener spec — ON-SET Phase 2 conversation-status transitions.
// -----------------------------------------------------------------------------
// The listener is the ONLY writer of Thread.conversationStatus. Coverage:
//   booking.accepted   → narration · CONFIRMED · contact.revealed follow-up
//                        (both-locale render)
//   booking.declined   → narration · PENDING (reopen guard lives in the
//                        service — see messaging.service.spec)
//   booking.cancelled  → narration · ARCHIVED + close
//   booking.completed  → narration · ARCHIVED + close
//   booking.issued     → narration only, no transition
//   application.rejected/withdrawn → closeThreadForApplication (which
//                        stamps ARCHIVED — see repository closeThread)
//   error discipline   → handlers swallow + log, never throw
// =============================================================================

function makePrisma() {
  return {
    thread: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'thread-1',
        talent: { userId: 'user-talent' },
      }),
    },
    user: {
      findUnique: jest.fn().mockResolvedValue({ locale: 'en' }),
    },
  };
}

function makeMessaging() {
  return {
    ensureThreadForApplication: jest
      .fn()
      .mockResolvedValue({ id: 'thread-1', created: false }),
    appendSystemMessage: jest.fn().mockResolvedValue(undefined),
    closeThreadForApplication: jest.fn().mockResolvedValue(undefined),
    setConversationStatus: jest.fn().mockResolvedValue(undefined),
  };
}

function makeListener() {
  const prisma = makePrisma();
  const messaging = makeMessaging();
  const listener = new MessagingListener(
    messaging as unknown as MessagingService,
    prisma as unknown as PrismaService,
  );
  return { listener, prisma, messaging };
}

const bookingPayload: BookingEventPayload = {
  bookingId: 'booking-1',
  applicationId: 'application-1',
  roleId: 'role-1',
  talentId: 'talent-1',
  producerId: 'producer-1',
  recipientUserId: 'user-1',
  roleTitle: 'Lead',
  projectTitle: 'Cairo Nights',
  producerCompanyName: 'Mizan Studios',
  talentDisplayName: 'Sara Test',
};

const applicationPayload: ApplicationStatusChangedPayload = {
  applicationId: 'application-1',
  roleId: 'role-1',
  talentId: 'talent-1',
  producerId: 'producer-1',
  talentUserId: 'user-talent',
  producerUserId: 'user-prod',
  recipientUserId: 'user-talent',
  roleTitle: 'Lead',
  projectTitle: 'Cairo Nights',
  producerCompanyName: 'Mizan Studios',
  talentDisplayName: 'Sara Test',
};

describe('MessagingListener booking.accepted', () => {
  it('narrates, stamps CONFIRMED, then appends the contact.revealed follow-up', async () => {
    const { listener, messaging } = makeListener();

    await listener.onBookingAccepted(bookingPayload);

    expect(messaging.setConversationStatus).toHaveBeenCalledWith(
      'application-1',
      'CONFIRMED',
    );
    expect(messaging.appendSystemMessage).toHaveBeenCalledTimes(2);
    // First append is the narration for the domain event itself.
    expect(messaging.appendSystemMessage).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        threadId: 'thread-1',
        systemEventType: 'booking.accepted',
        bookingId: 'booking-1',
      }),
    );
    // Second append is the synthetic contact-reveal notice — same
    // recipient, same booking reference.
    expect(messaging.appendSystemMessage).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        threadId: 'thread-1',
        toId: 'user-1',
        systemEventType: 'contact.revealed',
        bookingId: 'booking-1',
        body: 'Booking confirmed — you can now share phone numbers and contact details in this chat.',
      }),
    );
    // Ordering: the status flip lands before the reveal message so a
    // client refetching on the new message already sees CONFIRMED.
    const statusOrder =
      messaging.setConversationStatus.mock.invocationCallOrder[0];
    const revealOrder = messaging.appendSystemMessage.mock.invocationCallOrder[1];
    expect(statusOrder).toBeLessThan(revealOrder);
  });

  it('renders the contact.revealed follow-up in Arabic for ar-locale recipients', async () => {
    const { listener, prisma, messaging } = makeListener();
    prisma.user.findUnique.mockResolvedValue({ locale: 'ar' });

    await listener.onBookingAccepted(bookingPayload);

    expect(messaging.appendSystemMessage).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        systemEventType: 'contact.revealed',
        body: 'تم تأكيد الحجز — تقدروا دلوقتي تتبادلوا أرقام التليفون وبيانات التواصل هنا.',
      }),
    );
  });
});

describe('MessagingListener booking.declined', () => {
  it('narrates and returns the conversation to PENDING (service guards closed threads)', async () => {
    const { listener, messaging } = makeListener();

    await listener.onBookingDeclined(bookingPayload);

    expect(messaging.setConversationStatus).toHaveBeenCalledWith(
      'application-1',
      'PENDING',
    );
    // Only the narration lands — no contact.revealed on a decline.
    expect(messaging.appendSystemMessage).toHaveBeenCalledTimes(1);
    expect(messaging.appendSystemMessage).toHaveBeenCalledWith(
      expect.objectContaining({ systemEventType: 'booking.declined' }),
    );
  });
});

describe('MessagingListener booking.cancelled / booking.completed', () => {
  it.each([
    ['onBookingCancelled', 'booking.cancelled'],
    ['onBookingCompleted', 'booking.completed'],
  ] as const)('%s archives and closes the thread after the narration', async (method, eventType) => {
    const { listener, messaging } = makeListener();

    await listener[method](bookingPayload);

    expect(messaging.appendSystemMessage).toHaveBeenCalledWith(
      expect.objectContaining({ systemEventType: eventType }),
    );
    expect(messaging.setConversationStatus).toHaveBeenCalledWith(
      'application-1',
      'ARCHIVED',
      { close: true },
    );
  });
});

describe('MessagingListener booking.issued', () => {
  it('narrates without any conversation-status transition', async () => {
    const { listener, messaging } = makeListener();

    await listener.onBookingIssued(bookingPayload);

    expect(messaging.appendSystemMessage).toHaveBeenCalledTimes(1);
    expect(messaging.setConversationStatus).not.toHaveBeenCalled();
  });
});

describe('MessagingListener application terminal events', () => {
  it.each([['onApplicationRejected'], ['onApplicationWithdrawn']] as const)(
    '%s closes the thread (close path stamps ARCHIVED)',
    async (method) => {
      const { listener, messaging } = makeListener();

      await listener[method](applicationPayload);

      expect(messaging.closeThreadForApplication).toHaveBeenCalledWith(
        'application-1',
      );
    },
  );
});

describe('MessagingListener error discipline', () => {
  it('skips narration + transition when no thread exists for the application', async () => {
    const { listener, prisma, messaging } = makeListener();
    prisma.thread.findUnique.mockResolvedValue(null);

    await listener.onBookingAccepted(bookingPayload);

    expect(messaging.appendSystemMessage).not.toHaveBeenCalled();
    expect(messaging.setConversationStatus).not.toHaveBeenCalled();
  });

  it('swallows append failures instead of throwing (booking txn already committed)', async () => {
    const { listener, messaging } = makeListener();
    messaging.appendSystemMessage.mockRejectedValue(new Error('db down'));

    await expect(
      listener.onBookingCompleted(bookingPayload),
    ).resolves.toBeUndefined();
  });

  it('swallows transition failures after the narration landed', async () => {
    const { listener, messaging } = makeListener();
    messaging.setConversationStatus.mockRejectedValue(new Error('db down'));

    await expect(
      listener.onBookingCancelled(bookingPayload),
    ).resolves.toBeUndefined();
  });
});
