import type { BookingEventPayload } from '@shared';

// Mock expo-server-sdk to side-step its node-protocol ESM imports that
// jest's CommonJS transform can't handle. NotificationListener transitively
// imports PushService for DI, which imports expo-server-sdk. Mirrors the
// workaround in push.service.spec.ts.
jest.mock('expo-server-sdk', () => ({
  Expo: class {
    constructor(_opts: unknown) {}
    static isExpoPushToken(token: string): boolean {
      return typeof token === 'string' && token.startsWith('ExponentPushToken[');
    }
    chunkPushNotifications(messages: unknown[]) {
      return [messages];
    }
    async sendPushNotificationsAsync(messages: { to: string }[]) {
      return messages.map(() => ({ status: 'ok', id: 'mock-receipt' }));
    }
  },
}));

import type { PrismaService } from '../../infra/prisma/prisma.service';
import type { PushService } from '../push/push.service';

import { NotificationListener } from './notification.listener';
import type { NotificationService } from './notification.service';

// =============================================================================
// NotificationListener spec — covers deep-link routing for booking events.
// -----------------------------------------------------------------------------
// Every booking.* event should deep-link into the conversation thread when
// one exists for the booking's application, and fall back to the legacy
// app/booking routes only when no thread exists yet.
// =============================================================================

function makePrisma() {
  return {
    thread: { findUnique: jest.fn() },
    user: {
      findUnique: jest.fn().mockResolvedValue({ locale: 'en' }),
    },
  };
}

function makeNotifications() {
  return {
    record: jest.fn().mockResolvedValue(undefined),
  };
}

function makePush() {
  return {
    fanOut: jest.fn().mockResolvedValue(undefined),
  };
}

function makeListener() {
  const prisma = makePrisma();
  const notifications = makeNotifications();
  const push = makePush();
  const listener = new NotificationListener(
    notifications as unknown as NotificationService,
    prisma as unknown as PrismaService,
    push as unknown as PushService,
  );
  return { listener, prisma, notifications, push };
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
  talentDisplayName: 'Mario Sobhy',
};

describe('NotificationListener booking deep-links', () => {
  it('routes booking notifications to the thread when one exists', async () => {
    const { listener, prisma, notifications } = makeListener();
    prisma.thread.findUnique.mockResolvedValue({ id: 'thread-1' });

    await listener.onBookingIssued(bookingPayload);

    expect(notifications.record).toHaveBeenCalledWith(
      expect.objectContaining({ actionRoute: '/threads/thread-1' }),
    );
  });

  it('falls back to the booking route when no thread exists', async () => {
    const { listener, prisma, notifications } = makeListener();
    prisma.thread.findUnique.mockResolvedValue(null);

    await listener.onBookingIssued(bookingPayload);

    expect(notifications.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actionRoute: `/bookings/${bookingPayload.bookingId}`,
      }),
    );
  });
});
