import type { EventEmitter2 } from "@nestjs/event-emitter";
import type { Rating } from "@prisma/client";

import { Events } from "@shared";

import { NotFoundError } from "../../common/errors/app-error";
import {
  BookingClosedError,
  ReviewAlreadyExistsError,
  ReviewNotEligibleError,
} from "../../common/errors/domain-errors";

import type { BookingForRating, RatingRepository } from "./rating.repository";
import { RatingService } from "./rating.service";

// =============================================================================
// RatingService spec — participant guard (404 leak-proof), COMPLETED-only
// gate, one-per-direction conflict, comment sanitization + flag, event
// emission to the ratee, and double-blind reads.
// =============================================================================

function makeBooking(
  overrides: Partial<BookingForRating> = {},
): BookingForRating {
  return {
    id: "b1",
    applicationId: "app1",
    roleId: "r1",
    talentId: "t1",
    producerId: "p1",
    status: "COMPLETED",
    agreedPayStatus: "PAID",
    agreedPayAmountEgp: 5000,
    note: null,
    cancellationReason: null,
    cancelReasonCode: null,
    declineReason: null,
    issuedAt: new Date("2026-01-01T10:00:00Z"),
    acceptedAt: new Date("2026-01-02T10:00:00Z"),
    declinedAt: null,
    cancelledAt: null,
    completedAt: new Date("2026-01-10T10:00:00Z"),
    talent: {
      id: "t1",
      userId: "u-talent",
      displayName: "Sara Test",
      blockedProducers: [],
    },
    producer: { id: "p1", userId: "u-prod", companyName: "Mizan Studios" },
    role: { title: "Lead", project: { title: "Cairo Nights" } },
    ...overrides,
  } as BookingForRating;
}

function makeRatingRow(overrides: Partial<Rating> = {}): Rating {
  return {
    id: "rat1",
    bookingId: "b1",
    direction: "TALENT_RATES_PRODUCER",
    talentId: "t1",
    producerId: "p1",
    score: 5,
    comment: null,
    flagged: false,
    createdAt: new Date("2026-01-11T10:00:00Z"),
    ...overrides,
  };
}

function makeService(booking: BookingForRating | null = makeBooking()) {
  const repo = {
    findBooking: jest.fn().mockResolvedValue(booking),
    findByBooking: jest.fn().mockResolvedValue([]),
    createAndRecalcAggregates: jest.fn().mockImplementation((data) =>
      Promise.resolve(
        makeRatingRow({
          direction: data.direction,
          score: data.score,
          comment: data.comment,
          flagged: data.flagged,
        }),
      ),
    ),
  };
  const events = { emitAsync: jest.fn() };
  const service = new RatingService(
    repo as unknown as RatingRepository,
    events as unknown as EventEmitter2,
  );
  return { service, repo, events };
}

describe("RatingService.submit", () => {
  it("404s for unknown booking", async () => {
    const { service } = makeService(null);
    await expect(
      service.submit("u-talent", "nope", { score: 5 }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("404s (not 403) when the caller is not a participant", async () => {
    const { service } = makeService();
    await expect(
      service.submit("u-stranger", "b1", { score: 5 }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("rejects ratings on non-completed bookings", async () => {
    const { service } = makeService(makeBooking({ status: "ACCEPTED" }));
    await expect(
      service.submit("u-talent", "b1", { score: 5 }),
    ).rejects.toBeInstanceOf(ReviewNotEligibleError);
  });

  // Round 4 simplification 02: a completed booking stays read only while the
  // talent has the producer blocked, so neither side can rate it.
  it.each([
    ["the talent", "u-talent"],
    ["the producer", "u-prod"],
  ])(
    "refuses a rating from %s with BOOKING_CLOSED while the talent has the producer blocked",
    async (_who, userId) => {
      const { service, repo, events } = makeService(
        makeBooking({
          talent: {
            id: "t1",
            userId: "u-talent",
            displayName: "Sara Test",
            blockedProducers: ["p1"],
          },
        } as Partial<BookingForRating>),
      );
      await expect(
        service.submit(userId, "b1", { score: 5 }),
      ).rejects.toBeInstanceOf(BookingClosedError);
      expect(repo.createAndRecalcAggregates).not.toHaveBeenCalled();
      expect(events.emitAsync).not.toHaveBeenCalled();
    },
  );

  it("still 404s a stranger on a closed booking (no hint it exists)", async () => {
    const { service } = makeService(
      makeBooking({
        talent: {
          id: "t1",
          userId: "u-talent",
          displayName: "Sara Test",
          blockedProducers: ["p1"],
        },
      } as Partial<BookingForRating>),
    );
    await expect(
      service.submit("u-stranger", "b1", { score: 5 }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it("rejects a second rating from the same side", async () => {
    const { service, repo } = makeService();
    repo.findByBooking.mockResolvedValueOnce([
      makeRatingRow({ direction: "TALENT_RATES_PRODUCER" }),
    ]);
    await expect(
      service.submit("u-talent", "b1", { score: 4 }),
    ).rejects.toBeInstanceOf(ReviewAlreadyExistsError);
  });

  it("talent rates producer: correct direction + event to producer user", async () => {
    const { service, repo, events } = makeService();
    const view = await service.submit("u-talent", "b1", { score: 4 });
    expect(view.direction).toBe("TALENT_RATES_PRODUCER");
    expect(repo.createAndRecalcAggregates).toHaveBeenCalledWith(
      expect.objectContaining({
        direction: "TALENT_RATES_PRODUCER",
        talentId: "t1",
        producerId: "p1",
        score: 4,
      }),
    );
    expect(events.emitAsync).toHaveBeenCalledWith(
      Events.RatingCreated,
      expect.objectContaining({
        recipientUserId: "u-prod",
        raterDisplayName: "Sara Test",
      }),
    );
  });

  it("producer rates talent: opposite direction + event to talent user", async () => {
    const { service, events } = makeService();
    const view = await service.submit("u-prod", "b1", { score: 5 });
    expect(view.direction).toBe("PRODUCER_RATES_TALENT");
    expect(events.emitAsync).toHaveBeenCalledWith(
      Events.RatingCreated,
      expect.objectContaining({
        recipientUserId: "u-talent",
        raterDisplayName: "Mizan Studios",
      }),
    );
  });

  it("sanitizes leaky comments and flags the row", async () => {
    const { service, repo } = makeService();
    await service.submit("u-talent", "b1", {
      score: 5,
      comment: "Great shoot, call me on 01001234567",
    });
    const arg = repo.createAndRecalcAggregates.mock.calls[0][0];
    expect(arg.flagged).toBe(true);
    expect(arg.comment).not.toContain("01001234567");
  });
});

describe("RatingService.forBooking", () => {
  it("hides the counterparty rating until the caller has rated", async () => {
    const { service, repo } = makeService();
    repo.findByBooking.mockResolvedValueOnce([
      makeRatingRow({ direction: "PRODUCER_RATES_TALENT", score: 3 }),
    ]);
    const result = await service.forBooking("u-talent", "b1");
    expect(result.mine).toBeNull();
    expect(result.counterparty).toBeNull();
    expect(result.counterpartySubmitted).toBe(true);
  });

  it("reveals the counterparty rating once both sides rated", async () => {
    const { service, repo } = makeService();
    repo.findByBooking.mockResolvedValueOnce([
      makeRatingRow({ id: "mine", direction: "TALENT_RATES_PRODUCER" }),
      makeRatingRow({ id: "theirs", direction: "PRODUCER_RATES_TALENT" }),
    ]);
    const result = await service.forBooking("u-talent", "b1");
    expect(result.mine?.id).toBe("mine");
    expect(result.counterparty?.id).toBe("theirs");
    expect(result.counterpartySubmitted).toBe(true);
  });

  it("404s for non-participants", async () => {
    const { service } = makeService();
    await expect(service.forBooking("u-stranger", "b1")).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});
