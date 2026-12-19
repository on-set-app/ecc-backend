import { BookingClosedError } from "../../common/errors/domain-errors";
import type { PrismaService } from "../../infra/prisma/prisma.service";

import { RatingRepository, type CreateRatingData } from "./rating.repository";

// =============================================================================
// RatingRepository spec — Phase 4 recommendPct: recomputed inside the same
// transaction as the avg/count cache, share of scores ≥ threshold, and null
// under the minimum sample size. The Prisma transaction is mocked so the
// talentProfile.update payload is assertable.
// =============================================================================

function makePrisma() {
  const tx = {
    rating: {
      create: jest
        .fn()
        .mockImplementation(async ({ data }: { data: unknown }) => ({
          id: "rat1",
          ...(data as object),
        })),
      aggregate: jest.fn(),
      count: jest.fn(),
    },
    talentProfile: {
      update: jest.fn().mockResolvedValue(undefined),
      // assertBookingOpen: 0 = the talent has not blocked the producer.
      count: jest.fn().mockResolvedValue(0),
    },
    producerProfile: { update: jest.fn().mockResolvedValue(undefined) },
    // The talent row lock taken before the block check.
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
  const prisma = {
    $transaction: jest
      .fn()
      .mockImplementation(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  return { prisma, tx };
}

function ratingData(
  overrides: Partial<CreateRatingData> = {},
): CreateRatingData {
  return {
    bookingId: "b1",
    direction: "PRODUCER_RATES_TALENT",
    talentId: "t1",
    producerId: "p1",
    score: 5,
    comment: null,
    flagged: false,
    ...overrides,
  };
}

describe("RatingRepository.createAndRecalcAggregates — recommendPct", () => {
  it("stores round(100·count(score≥4)/count) once the sample reaches the minimum", async () => {
    const { prisma, tx } = makePrisma();
    tx.rating.aggregate.mockResolvedValue({ _avg: { score: 4.25 }, _count: 4 });
    tx.rating.count.mockResolvedValue(3); // 3 of 4 scored ≥ 4

    const repo = new RatingRepository(prisma as unknown as PrismaService);
    await repo.createAndRecalcAggregates(ratingData());

    expect(tx.rating.count).toHaveBeenCalledWith({
      where: {
        talentId: "t1",
        direction: "PRODUCER_RATES_TALENT",
        score: { gte: 4 },
      },
    });
    expect(tx.talentProfile.update).toHaveBeenCalledWith({
      where: { id: "t1" },
      data: { ratingAvg: 4.25, ratingCount: 4, ratingRecommendPct: 75 },
    });
  });

  it("stores null below the minimum sample size (a lone 5-star must not read 100%)", async () => {
    const { prisma, tx } = makePrisma();
    tx.rating.aggregate.mockResolvedValue({ _avg: { score: 5 }, _count: 2 });
    tx.rating.count.mockResolvedValue(2);

    const repo = new RatingRepository(prisma as unknown as PrismaService);
    await repo.createAndRecalcAggregates(ratingData());

    expect(tx.talentProfile.update).toHaveBeenCalledWith({
      where: { id: "t1" },
      data: { ratingAvg: 5, ratingCount: 2, ratingRecommendPct: null },
    });
  });

  it("rounds to the nearest integer", async () => {
    const { prisma, tx } = makePrisma();
    tx.rating.aggregate.mockResolvedValue({ _avg: { score: 4 }, _count: 3 });
    tx.rating.count.mockResolvedValue(2); // 66.67 → 67

    const repo = new RatingRepository(prisma as unknown as PrismaService);
    await repo.createAndRecalcAggregates(ratingData());

    expect(tx.talentProfile.update).toHaveBeenCalledWith({
      where: { id: "t1" },
      data: expect.objectContaining({ ratingRecommendPct: 67 }),
    });
  });

  it("leaves the talent-rates-producer branch untouched (no recommendPct)", async () => {
    const { prisma, tx } = makePrisma();
    tx.rating.aggregate.mockResolvedValue({ _avg: { score: 4 }, _count: 1 });

    const repo = new RatingRepository(prisma as unknown as PrismaService);
    await repo.createAndRecalcAggregates(
      ratingData({ direction: "TALENT_RATES_PRODUCER" }),
    );

    expect(tx.rating.count).not.toHaveBeenCalled();
    expect(tx.producerProfile.update).toHaveBeenCalledWith({
      where: { id: "p1" },
      data: { ratingAvg: 4, ratingCount: 1 },
    });
    expect(tx.talentProfile.update).not.toHaveBeenCalled();
  });
});

describe("RatingRepository.createAndRecalcAggregates — block (simplification 02)", () => {
  it("locks the talent row, then refuses with BOOKING_CLOSED when the talent blocked the producer", async () => {
    const { prisma, tx } = makePrisma();
    tx.talentProfile.count.mockResolvedValue(1);

    const repo = new RatingRepository(prisma as unknown as PrismaService);
    await expect(repo.createAndRecalcAggregates(ratingData())).rejects.toThrow(
      BookingClosedError,
    );

    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.talentProfile.count).toHaveBeenCalledWith({
      where: { id: "t1", blockedProducers: { has: "p1" } },
    });
    expect(tx.rating.create).not.toHaveBeenCalled();
    expect(tx.talentProfile.update).not.toHaveBeenCalled();
  });
});
