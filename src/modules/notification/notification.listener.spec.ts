import type { BookingEventPayload } from "@shared";

// Mock expo-server-sdk to side-step its node-protocol ESM imports that
// jest's CommonJS transform can't handle. NotificationListener transitively
// imports PushService for DI, which imports expo-server-sdk. Mirrors the
// workaround in push.service.spec.ts.
jest.mock("expo-server-sdk", () => ({
  Expo: class {
    constructor(_opts: unknown) {}
    static isExpoPushToken(token: string): boolean {
      return (
        typeof token === "string" && token.startsWith("ExponentPushToken[")
      );
    }
    chunkPushNotifications(messages: unknown[]) {
      return [messages];
    }
    async sendPushNotificationsAsync(messages: { to: string }[]) {
      return messages.map(() => ({ status: "ok", id: "mock-receipt" }));
    }
  },
}));

import type { PrismaService } from "../../infra/prisma/prisma.service";
import type { PushService } from "../push/push.service";

import { NotificationListener } from "./notification.listener";
import { NotificationSender } from "./notification.sender";
import type { NotificationService } from "./notification.service";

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
      findUnique: jest.fn().mockResolvedValue({ locale: "en" }),
      findMany: jest.fn(async (args: { where: { id: { in: string[] } } }) =>
        args.where.id.in.map((id) => ({ id, locale: "en" })),
      ),
    },
  };
}

function makeNotifications() {
  return {
    record: jest.fn().mockResolvedValue({ id: "notif-1" }),
  };
}

function makePush() {
  return {
    fanOut: jest.fn().mockResolvedValue(undefined),
    fanOutMany: jest.fn().mockResolvedValue(undefined),
  };
}

function makeListener() {
  const prisma = makePrisma();
  const notifications = makeNotifications();
  const push = makePush();
  const sender = new NotificationSender(
    notifications as unknown as NotificationService,
    prisma as unknown as PrismaService,
    push as unknown as PushService,
  );
  const listener = new NotificationListener(
    sender,
    prisma as unknown as PrismaService,
  );
  return { listener, prisma, notifications, push };
}

const bookingPayload: BookingEventPayload = {
  bookingId: "booking-1",
  applicationId: "application-1",
  roleId: "role-1",
  talentId: "talent-1",
  producerId: "producer-1",
  recipientUserId: "user-1",
  roleTitle: "Lead",
  projectTitle: "Cairo Nights",
  producerCompanyName: "Mizan Studios",
  talentDisplayName: "Mario Sobhy",
};

describe("NotificationListener booking deep-links", () => {
  it("routes booking notifications to the thread when one exists", async () => {
    const { listener, prisma, notifications } = makeListener();
    prisma.thread.findUnique.mockResolvedValue({ id: "thread-1" });

    await listener.onBookingIssued(bookingPayload);

    expect(notifications.record).toHaveBeenCalledWith(
      expect.objectContaining({ actionRoute: "/threads/thread-1" }),
    );
  });

  it("falls back to the booking route when no thread exists", async () => {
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

// =============================================================================
// Verification decisions (ON-SET Phase 6)
// =============================================================================

describe("NotificationListener verification deep-links", () => {
  const base = {
    verificationId: "v1",
    recipientUserId: "user-1",
  };

  it("routes a talent identity decision to the identity screen", async () => {
    const { listener, notifications } = makeListener();

    await listener.onVerificationApproved({ ...base, kind: "NATIONAL_ID" });

    expect(notifications.record).toHaveBeenCalledWith(
      expect.objectContaining({ actionRoute: "/verify-identity" }),
    );
  });

  it("routes a producer licence decision to the producer form", async () => {
    // Regression guard: this was hardcoded to /verify-identity, which sent a
    // producer to a national-ID capture they have no way to file.
    const { listener, notifications } = makeListener();

    await listener.onVerificationRejected({
      ...base,
      kind: "FILM_SYNDICATE",
      reason: "Illegible",
    });

    expect(notifications.record).toHaveBeenCalledWith(
      expect.objectContaining({ actionRoute: "/verify-producer" }),
    );
  });

  it("routes an individual producer's NATIONAL_ID by who filed it (round 4 set 2)", async () => {
    const { listener, notifications } = makeListener();

    await listener.onVerificationApproved({
      ...base,
      kind: "NATIONAL_ID",
      filedAs: "PRODUCER",
    });

    expect(notifications.record).toHaveBeenCalledWith(
      expect.objectContaining({ actionRoute: "/verify-producer" }),
    );
  });

  it("says 'verified' for an approval that grants — the expiry sweep's grant sends the same (2026-12-17)", async () => {
    const { listener, notifications } = makeListener();

    // What ProducerVerificationService.grantCompletedSets emits.
    await listener.onVerificationApproved({
      ...base,
      kind: "REPRESENTATIVE_ID",
      filedAs: "PRODUCER",
    });

    expect(notifications.record).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "VERIFICATION_APPROVED",
        title: "Verification approved",
        body: "Your verification was approved. Your account now shows as verified.",
        subjectId: "v1",
        actionRoute: "/verify-producer",
        params: expect.not.objectContaining({ incomplete: "1" }),
      }),
    );
  });

  it("uses the partly-approved copy when the producer still has documents to go", async () => {
    const { listener, notifications } = makeListener();

    await listener.onVerificationApproved({
      ...base,
      kind: "TAX_ID",
      filedAs: "PRODUCER",
      incomplete: true,
    });

    expect(notifications.record).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Verification partly approved",
        actionRoute: "/verify-producer",
      }),
    );
  });

  it("uses the renewal copy when an approved producer's renewal is not complete yet", async () => {
    const { listener, notifications } = makeListener();

    await listener.onVerificationApproved({
      ...base,
      kind: "REPRESENTATIVE_ID",
      filedAs: "PRODUCER",
      incomplete: true,
      renewal: true,
    });

    expect(notifications.record).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Renewal document approved",
        body: "One of your renewal documents was approved. Your verification renews once everything required is approved.",
        params: expect.objectContaining({ incomplete: "1", renewal: "1" }),
        actionRoute: "/verify-producer",
      }),
    );
  });

  it("writes the expiry notices against the producer profile", async () => {
    const { listener, notifications } = makeListener();
    const payload = {
      producerId: "prod-1",
      recipientUserId: "u1",
      expiresAt: "2027-01-01T00:00:00.000Z",
      daysLeft: 7,
    };

    await listener.onProducerVerificationExpiring(payload);
    await listener.onProducerVerificationExpired({ ...payload, daysLeft: 0 });

    expect(notifications.record).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        type: "PRODUCER_VERIFICATION_EXPIRING",
        subjectType: "profile",
        subjectId: "prod-1",
        actionRoute: "/verify-producer",
        body: expect.stringContaining("7 days"),
      }),
    );
    expect(notifications.record).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        type: "PRODUCER_VERIFICATION_EXPIRED",
        actionRoute: "/verify-producer",
      }),
    );
  });

  it("never names the document type in the rendered notification", async () => {
    // Asserted on the RENDERED title/body, because that is what reaches a
    // lock screen. "National ID rejected" tells anyone glancing at the phone
    // that this person submitted one.
    const { listener, notifications } = makeListener();

    await listener.onVerificationRejected({
      ...base,
      kind: "NATIONAL_ID",
      reason: "Blurry",
    });

    const [args] = notifications.record.mock.calls[0] as [
      { title: string; body: string },
    ];
    const rendered = `${args.title} ${args.body}`;
    expect(rendered).not.toMatch(/NATIONAL_ID/i);
    expect(rendered).not.toMatch(/national id/i);
    expect(rendered).not.toMatch(/passport/i);
    // The reviewer's reason still gets through — it's what makes a
    // re-submission actionable after the original was deleted.
    expect(rendered).toContain("Blurry");
  });
});

// =============================================================================
// ON-SET Phase 8 — delivery tiers.
//
// The tier is classified ONCE per notification and used for both the stored
// row and the push. The two must never disagree: a bell row claiming SILENT
// beside a push that woke the phone is worse than either alone.
// =============================================================================

describe("notification delivery tier", () => {
  it("stores the tier on the row and pushes it for INSTANT", async () => {
    const { listener, prisma, notifications, push } = makeListener();
    prisma.thread.findUnique.mockResolvedValue(null);

    await listener.onBookingIssued(bookingPayload);

    expect(notifications.record).toHaveBeenCalledWith(
      expect.objectContaining({ priority: "INSTANT" }),
    );
    expect(push.fanOut).toHaveBeenCalledWith(
      expect.objectContaining({ priority: "INSTANT" }),
    );
  });

  it("writes the bell row but sends NO push for a SILENT type", async () => {
    // The row is the whole tier: the user finds it next time they look.
    const { listener, notifications, push } = makeListener();

    await listener.onRoleMatched({
      recipientUserId: "user-1",
      roleId: "role-1",
      projectId: "proj-1",
      roleTitle: "Extra",
      projectTitle: "Cairo Nights",
      producerCompanyName: "Mizan Studios",
    } as never);

    expect(notifications.record).toHaveBeenCalledWith(
      expect.objectContaining({ priority: "SILENT" }),
    );
    expect(push.fanOut).not.toHaveBeenCalled();
  });

  it("agrees between the row and the push on every non-silent type", async () => {
    const { listener, prisma, notifications, push } = makeListener();
    prisma.thread.findUnique.mockResolvedValue(null);

    await listener.onBookingIssued(bookingPayload);

    const recorded = notifications.record.mock.calls[0][0] as {
      priority: string;
    };
    const pushed = push.fanOut.mock.calls[0][0] as { priority: string };
    expect(pushed.priority).toBe(recorded.priority);
  });
});

describe("NotificationListener.onProjectDatesChanged (decision G)", () => {
  it("writes one row per live applicant, linked to their application", async () => {
    const { listener, notifications } = makeListener();
    await listener.onProjectDatesChanged({
      projectId: "proj-1",
      projectTitle: "Cairo Nights",
      producerCompanyName: "Mizan Studios",
      shootStart: null,
      shootEnd: null,
      recipients: [
        { userId: "user-1", applicationId: "app-1" },
        { userId: "user-2", applicationId: "app-2" },
      ],
    });
    expect(notifications.record).toHaveBeenCalledTimes(2);
    expect(notifications.record).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "PROJECT_DATES_CHANGED",
        userId: "user-2",
        subjectId: "app-2",
        actionRoute: "/applications/app-2",
      }),
    );
  });

  it("pushes every applicant in ONE fan-out (round 4 C1: no per-recipient badge count)", async () => {
    const { listener, push } = makeListener();
    await listener.onProjectDatesChanged({
      projectId: "proj-1",
      projectTitle: "Cairo Nights",
      producerCompanyName: "Mizan Studios",
      shootStart: null,
      shootEnd: null,
      recipients: [
        { userId: "user-1", applicationId: "app-1" },
        { userId: "user-2", applicationId: "app-2" },
      ],
    });
    expect(push.fanOut).not.toHaveBeenCalled();
    expect(push.fanOutMany).toHaveBeenCalledTimes(1);
    expect(push.fanOutMany).toHaveBeenCalledWith([
      expect.objectContaining({
        recipientUserId: "user-1",
        actionRoute: "/applications/app-1",
      }),
      expect.objectContaining({
        recipientUserId: "user-2",
        actionRoute: "/applications/app-2",
      }),
    ]);
  });
});

describe("NotificationListener stores template params", () => {
  it("records the tokens so the feed can re-render in another locale", async () => {
    const { listener, prisma, notifications } = makeListener();
    prisma.thread.findUnique.mockResolvedValue(null);
    await listener.onBookingDeclined({ ...bookingPayload, reason: "busy" });
    expect(notifications.record).toHaveBeenCalledWith(
      expect.objectContaining({
        params: expect.objectContaining({
          role: "Lead",
          talent: "Mario Sobhy",
          reason: "busy",
        }),
      }),
    );
  });
});

describe("NotificationListener.onReferralSeatEarned (talent referral program)", () => {
  it("stores REFERRAL_SEAT_EARNED on the inviter's profile and pushes seatsLeft", async () => {
    const { listener, notifications, push } = makeListener();

    await listener.onReferralSeatEarned({
      recipientUserId: "inviter-1",
      talentProfileId: "tp-1",
      codeId: "code-1",
      seatsLeft: 3,
    });

    expect(notifications.record).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "inviter-1",
        type: "REFERRAL_SEAT_EARNED",
        subjectType: "profile",
        subjectId: "tp-1",
        actionRoute: "/invite-friends",
        params: { seatsLeft: "3" },
        body: "A friend you invited got verified. You have 3 invites left.",
      }),
    );
    await new Promise((resolve) => setImmediate(resolve));
    const pushed = [...push.fanOut.mock.calls, ...push.fanOutMany.mock.calls]
      .flat(2)
      .find(
        (p: { recipientUserId?: string }) => p?.recipientUserId === "inviter-1",
      );
    expect(pushed).toMatchObject({
      actionRoute: "/invite-friends",
      data: { type: "REFERRAL_SEAT_EARNED", seatsLeft: 3 },
    });
  });
});

// Round 4 set 3: the producer's neutral notice after a talent's block.
describe("NotificationListener.onTalentUnavailable", () => {
  const payload = {
    recipientUserId: "user-producer",
    producerId: "producer-1",
    talentId: "talent-1",
    talentDisplayName: "Sara Test",
    projects: [
      { projectId: "proj-1", projectTitle: "Cairo Nights" },
      { projectId: "proj-2", projectTitle: "Nile Ad" },
    ],
    cancelledBookings: [],
  };

  it("writes one STANDARD row per project, linked to the project", async () => {
    const { listener, notifications } = makeListener();
    await listener.onTalentUnavailable(payload);
    expect(notifications.record).toHaveBeenCalledTimes(2);
    expect(notifications.record).toHaveBeenCalledWith({
      userId: "user-producer",
      type: "TALENT_UNAVAILABLE",
      priority: "STANDARD",
      title: "Availability update",
      body: "Sara Test is no longer available for Nile Ad.",
      subjectType: "project",
      subjectId: "proj-2",
      actionRoute: "/projects/proj-2",
      params: { talent: "Sara Test", project: "Nile Ad" },
    });
  });

  it("never mentions a block or a reason", async () => {
    const { listener, notifications } = makeListener();
    await listener.onTalentUnavailable(payload);
    const rows = notifications.record.mock.calls.map(
      ([row]) => row as { title: string; body: string },
    );
    for (const row of rows) {
      expect(`${row.title} ${row.body}`).not.toMatch(/block|reason/i);
    }
  });

  it("pushes the batch in one fan-out", async () => {
    const { listener, push } = makeListener();
    await listener.onTalentUnavailable(payload);
    expect(push.fanOutMany).toHaveBeenCalledTimes(1);
    expect(push.fanOutMany).toHaveBeenCalledWith([
      expect.objectContaining({ actionRoute: "/projects/proj-1" }),
      expect.objectContaining({ actionRoute: "/projects/proj-2" }),
    ]);
  });

  it("writes nothing for an empty project list", async () => {
    const { listener, notifications, push } = makeListener();
    await listener.onTalentUnavailable({ ...payload, projects: [] });
    expect(notifications.record).not.toHaveBeenCalled();
    expect(push.fanOutMany).not.toHaveBeenCalled();
  });

  // Simplification 02: a booking the block cancelled.
  const cancelled = {
    ...payload,
    projects: [{ projectId: "proj-1", projectTitle: "Cairo Nights" }],
    cancelledBookings: [
      {
        bookingId: "booking-9",
        applicationId: "app-9",
        roleTitle: "Lead",
        projectId: "proj-2",
        projectTitle: "Nile Ad",
      },
    ],
  };

  it("writes one INSTANT PRODUCER_BOOKING_CANCELLED row per cancelled booking, in the same batch", async () => {
    const { listener, notifications, push } = makeListener();
    await listener.onTalentUnavailable(cancelled);
    expect(notifications.record).toHaveBeenCalledTimes(2);
    expect(notifications.record).toHaveBeenCalledWith({
      userId: "user-producer",
      type: "PRODUCER_BOOKING_CANCELLED",
      priority: "INSTANT",
      title: "Booking cancelled",
      body: "Your booking of Sara Test for Lead on Nile Ad was cancelled.",
      subjectType: "booking",
      subjectId: "booking-9",
      actionRoute: "/applications/app-9",
      params: { talent: "Sara Test", role: "Lead", project: "Nile Ad" },
    });
    expect(notifications.record).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "TALENT_UNAVAILABLE",
        subjectId: "proj-1",
      }),
    );
    expect(push.fanOutMany).toHaveBeenCalledTimes(1);
  });

  it("keeps the booking notice neutral in both languages", async () => {
    const { listener, notifications, prisma } = makeListener();
    prisma.user.findMany.mockImplementation(
      async (args: { where: { id: { in: string[] } } }) =>
        args.where.id.in.map((id) => ({ id, locale: "ar" })),
    );
    await listener.onTalentUnavailable({ ...cancelled, projects: [] });
    const [row] = notifications.record.mock.calls.map(
      ([r]) => r as { title: string; body: string },
    );
    expect(row).toMatchObject({
      title: "الحجز اتلغى",
      body: "حجز Sara Test لدور Lead في Nile Ad اتلغى.",
    });
    expect(`${row.title} ${row.body}`).not.toMatch(/block|reason|حظر|بلوك/i);
  });
});
