import type {
  ApplicationStatusChangedPayload,
  BookingEventPayload,
  TapeRequestEventPayload,
} from "@shared";

import type { PrismaService } from "../../infra/prisma/prisma.service";

import { MessagingListener } from "./messaging.listener";
import type { MessagingService } from "./messaging.service";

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
        id: "thread-1",
        talent: { userId: "user-talent" },
      }),
    },
    user: {
      findUnique: jest.fn().mockResolvedValue({ locale: "en" }),
    },
  };
}

function makeMessaging() {
  return {
    ensureThreadForApplication: jest
      .fn()
      .mockResolvedValue({ id: "thread-1", created: false }),
    appendSystemMessage: jest.fn().mockResolvedValue(undefined),
    closeThreadForApplication: jest.fn().mockResolvedValue(undefined),
    // Resolves TRUE = "a write happened" — the accepted branch gates the
    // contact.revealed follow-up on this.
    setConversationStatus: jest.fn().mockResolvedValue(true),
    reopenForNewOffer: jest.fn().mockResolvedValue(undefined),
    // Resolves TRUE = "this sync confirmed the thread" — the accepted
    // branch gates the contact.revealed follow-up on it.
    syncConversationWithBooking: jest.fn().mockResolvedValue(false),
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
  bookingId: "booking-1",
  applicationId: "application-1",
  roleId: "role-1",
  talentId: "talent-1",
  producerId: "producer-1",
  recipientUserId: "user-1",
  roleTitle: "Lead",
  projectTitle: "Cairo Nights",
  producerCompanyName: "Mizan Studios",
  talentDisplayName: "Sara Test",
};

const applicationPayload: ApplicationStatusChangedPayload = {
  applicationId: "application-1",
  roleId: "role-1",
  talentId: "talent-1",
  producerId: "producer-1",
  talentUserId: "user-talent",
  producerUserId: "user-prod",
  recipientUserId: "user-talent",
  roleTitle: "Lead",
  projectTitle: "Cairo Nights",
  producerCompanyName: "Mizan Studios",
  talentDisplayName: "Sara Test",
};

describe("MessagingListener booking.accepted", () => {
  it("narrates, syncs the thread, then appends the contact.revealed follow-up", async () => {
    const { listener, messaging } = makeListener();
    messaging.syncConversationWithBooking.mockResolvedValue(true);

    await listener.onBookingAccepted(bookingPayload);

    expect(messaging.syncConversationWithBooking).toHaveBeenCalledWith(
      "application-1",
    );
    expect(messaging.appendSystemMessage).toHaveBeenCalledTimes(2);
    expect(messaging.appendSystemMessage).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        threadId: "thread-1",
        systemEventType: "booking.accepted",
        bookingId: "booking-1",
      }),
    );
    expect(messaging.appendSystemMessage).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        threadId: "thread-1",
        toId: "user-1",
        systemEventType: "contact.revealed",
        bookingId: "booking-1",
        body: "Booking confirmed — you can now share phone numbers and contact details in this chat.",
      }),
    );
    // The status lands before the reveal so a client refetching on the
    // new message already sees CONFIRMED.
    const syncOrder =
      messaging.syncConversationWithBooking.mock.invocationCallOrder[0];
    const revealOrder =
      messaging.appendSystemMessage.mock.invocationCallOrder[1];
    expect(syncOrder).toBeLessThan(revealOrder);
  });

  it("renders the contact.revealed follow-up in Arabic for ar-locale recipients", async () => {
    const { listener, prisma, messaging } = makeListener();
    messaging.syncConversationWithBooking.mockResolvedValue(true);
    prisma.user.findUnique.mockResolvedValue({ locale: "ar" });

    await listener.onBookingAccepted(bookingPayload);

    expect(messaging.appendSystemMessage).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        systemEventType: "contact.revealed",
        body: "الحجز اتأكد. تقدروا دلوقتي تتبادلوا أرقام التليفون وبيانات التواصل هنا.",
      }),
    );
  });

  it("skips the contact.revealed notice when the sync did not confirm the thread", async () => {
    const { listener, messaging } = makeListener();
    messaging.syncConversationWithBooking.mockResolvedValue(false);

    await listener.onBookingAccepted(bookingPayload);

    expect(messaging.appendSystemMessage).toHaveBeenCalledTimes(1);
    expect(messaging.appendSystemMessage).toHaveBeenCalledWith(
      expect.objectContaining({ systemEventType: "booking.accepted" }),
    );
  });
});

describe("MessagingListener booking events sync the thread from booking state", () => {
  it.each([
    ["onBookingIssued", "booking.issued"],
    ["onBookingDeclined", "booking.declined"],
    ["onBookingCancelled", "booking.cancelled"],
    ["onBookingCompleted", "booking.completed"],
  ] as const)("%s narrates and re-derives the status", async (method, key) => {
    const { listener, messaging } = makeListener();

    await listener[method](bookingPayload);

    expect(messaging.appendSystemMessage).toHaveBeenCalledWith(
      expect.objectContaining({ systemEventType: key }),
    );
    expect(messaging.syncConversationWithBooking).toHaveBeenCalledWith(
      "application-1",
    );
  });

  it("still syncs when the narration append fails", async () => {
    const { listener, messaging } = makeListener();
    messaging.appendSystemMessage.mockRejectedValueOnce(new Error("db blip"));

    await expect(
      listener.onBookingCancelled(bookingPayload),
    ).resolves.toBeUndefined();

    expect(messaging.syncConversationWithBooking).toHaveBeenCalledWith(
      "application-1",
    );
  });
});

describe("MessagingListener application terminal events", () => {
  it.each([["onApplicationRejected"], ["onApplicationWithdrawn"]] as const)(
    "%s closes the thread (close path stamps ARCHIVED)",
    async (method) => {
      const { listener, messaging } = makeListener();

      await listener[method](applicationPayload);

      expect(messaging.closeThreadForApplication).toHaveBeenCalledWith(
        "application-1",
      );
    },
  );
});

describe("MessagingListener error discipline", () => {
  it("skips narration + transition when no thread exists for the application", async () => {
    const { listener, prisma, messaging } = makeListener();
    prisma.thread.findUnique.mockResolvedValue(null);

    await listener.onBookingAccepted(bookingPayload);

    expect(messaging.appendSystemMessage).not.toHaveBeenCalled();
    expect(messaging.syncConversationWithBooking).not.toHaveBeenCalled();
  });

  it("swallows append failures instead of throwing (booking txn already committed)", async () => {
    const { listener, messaging } = makeListener();
    messaging.appendSystemMessage.mockRejectedValue(new Error("db down"));

    await expect(
      listener.onBookingCompleted(bookingPayload),
    ).resolves.toBeUndefined();
  });

  it("swallows transition failures after the narration landed", async () => {
    const { listener, messaging } = makeListener();
    messaging.syncConversationWithBooking.mockRejectedValue(
      new Error("db down"),
    );

    await expect(
      listener.onBookingCancelled(bookingPayload),
    ).resolves.toBeUndefined();
  });
});

// =============================================================================
// Self-tape narration (ON-SET Phase 9)
// =============================================================================
function tapePayload(
  overrides: Partial<TapeRequestEventPayload> = {},
): TapeRequestEventPayload {
  return {
    tapeRequestId: "tape-1",
    applicationId: "application-1",
    roleId: "role-1",
    talentId: "talent-1",
    producerId: "producer-1",
    recipientUserId: "user-1",
    roleTitle: "Lead",
    projectTitle: "Film",
    producerCompanyName: "Acme",
    talentDisplayName: "Nour",
    ...overrides,
  };
}

describe("MessagingListener — self-tape narration", () => {
  it("narrates a tape request into the thread", async () => {
    const { listener, messaging } = makeListener();

    // The talent is the recipient of a new request.
    await listener.onTapeRequestCreated(
      tapePayload({ recipientUserId: "user-talent" }),
    );

    expect(messaging.appendSystemMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: "thread-1",
        toId: "user-talent",
        systemEventType: "tape_request.created",
        body: "Acme asked you for a self-tape for Lead.",
        systemParams: expect.objectContaining({
          producer: "Acme",
          talent: "Nour",
          role: "Lead",
        }),
      }),
    );
  });

  it("never touches the conversation status", async () => {
    // The redaction gate belongs to bookings. A tape request is an ask,
    // not a commitment, and must not unlock contact details.
    const { listener, messaging } = makeListener();

    await listener.onTapeRequestSubmitted(tapePayload());
    await listener.onTapeRequestDeclined(
      tapePayload({ reason: "Away that week" }),
    );
    await listener.onTapeRequestCancelled(tapePayload());

    expect(messaging.setConversationStatus).not.toHaveBeenCalled();
    expect(messaging.closeThreadForApplication).not.toHaveBeenCalled();
  });

  it("carries a decline reason when there is one", async () => {
    const { listener, messaging } = makeListener();

    await listener.onTapeRequestDeclined(
      tapePayload({ reason: "Away that week" }),
    );

    expect(messaging.appendSystemMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        body: "Nour turned down the self-tape request. Reason: Away that week",
      }),
    );
  });

  it("stays quiet when there is no thread — a tape can precede shortlisting", async () => {
    const { listener, prisma, messaging } = makeListener();
    prisma.thread.findUnique.mockResolvedValue(null);

    await listener.onTapeRequestCreated(tapePayload());

    expect(messaging.appendSystemMessage).not.toHaveBeenCalled();
  });

  it("swallows a narration failure rather than breaking the tape transition", async () => {
    const { listener, messaging } = makeListener();
    messaging.appendSystemMessage.mockRejectedValueOnce(new Error("db down"));

    await expect(
      listener.onTapeRequestCreated(tapePayload()),
    ).resolves.toBeUndefined();
  });
});

// =============================================================================
// QA 2026-11-02 — per-side wording and stored tokens
// =============================================================================
describe("MessagingListener per-side narration", () => {
  it("renders the fallback body for the recipient's side (producer)", async () => {
    const { listener, messaging } = makeListener();
    // user-1 is not the talent → the producer receives the accept line.
    await listener.onBookingAccepted(bookingPayload);
    expect(messaging.appendSystemMessage).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        body: "Sara Test accepted the booking for Lead.",
        systemParams: expect.objectContaining({ talent: "Sara Test" }),
      }),
    );
  });

  it("stores both participants' names on the shortlist welcome line", async () => {
    const { listener, messaging } = makeListener();
    messaging.ensureThreadForApplication.mockResolvedValueOnce({
      id: "thread-1",
      created: true,
    });
    await listener.onShortlisted(applicationPayload);
    expect(messaging.appendSystemMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        toId: "user-talent",
        systemEventType: "application.shortlisted",
        systemParams: expect.objectContaining({
          producer: "Mizan Studios",
          talent: "Sara Test",
        }),
      }),
    );
  });
});

describe("MessagingListener talent.blocked_producer", () => {
  it("closes every thread between the pair", async () => {
    const { listener, messaging } = makeListener();
    const closeThreadsBetween = jest.fn().mockResolvedValue(undefined);
    (messaging as Record<string, unknown>).closeThreadsBetween =
      closeThreadsBetween;
    await listener.onTalentBlockedProducer({
      talentId: "talent-1",
      producerId: "producer-1",
      closedThreads: 2,
    });
    expect(closeThreadsBetween).toHaveBeenCalledWith(
      "talent-1",
      "producer-1",
      2,
    );
  });
});

describe("MessagingListener talent.unblocked_producer", () => {
  it("reopens the threads the block closed", async () => {
    const { listener, messaging } = makeListener();
    const reopenThreadsBetween = jest.fn().mockResolvedValue(undefined);
    (messaging as Record<string, unknown>).reopenThreadsBetween =
      reopenThreadsBetween;
    await listener.onTalentUnblockedProducer({
      talentId: "talent-1",
      producerId: "producer-1",
    });
    expect(reopenThreadsBetween).toHaveBeenCalledWith("talent-1", "producer-1");
  });
});
