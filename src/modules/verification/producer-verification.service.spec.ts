import type { EventEmitter2 } from "@nestjs/event-emitter";

import type { PrismaService } from "../../infra/prisma/prisma.service";

import { ProducerVerificationService } from "./producer-verification.service";

// =============================================================================
// Round 4 set 2 — ProducerVerificationService's sweeps against a mocked
// Prisma: the guarded writes that make them safe to race with an approval.
// The rules themselves are covered in producer-verification.policy.spec.ts
// and end to end in test/integration/producer-verification.spec.ts.
// =============================================================================

const NOW = new Date("2026-12-12T10:00:00.000Z");
const days = (n: number): Date => new Date(NOW.getTime() + n * 86_400_000);

function make() {
  const producerProfile = {
    findMany: jest.fn().mockResolvedValue([]),
    updateMany: jest.fn().mockResolvedValue({ count: 1 }),
  };
  const prisma = { producerProfile };
  const events = { emitAsync: jest.fn().mockResolvedValue([]) };
  const svc = new ProducerVerificationService(
    prisma as unknown as PrismaService,
    events as unknown as EventEmitter2,
  );
  return { svc, prisma, events };
}

describe("ProducerVerificationService.sweepReminders", () => {
  it("stamps and notifies only the cycle it read", async () => {
    const { svc, prisma, events } = make();
    const expiresAt = days(20);
    prisma.producerProfile.findMany
      .mockResolvedValueOnce([]) // 7-day step
      .mockResolvedValueOnce([
        { id: "p1", userId: "u1", verificationExpiresAt: expiresAt },
      ]);

    expect(await svc.sweepReminders(NOW, 10)).toBe(1);

    expect(prisma.producerProfile.updateMany).toHaveBeenCalledWith({
      where: {
        id: "p1",
        verified: true,
        verificationExpiresAt: expiresAt,
        verificationReminder30SentAt: null,
      },
      data: { verificationReminder30SentAt: NOW },
    });
    expect(events.emitAsync).toHaveBeenCalledWith(
      "producer_verification.expiring",
      expect.objectContaining({ producerId: "p1", daysLeft: 20 }),
    );
  });

  it("sends nothing when a renewal moved the end date after the read", async () => {
    const { svc, prisma, events } = make();
    const stale = days(5);
    prisma.producerProfile.findMany.mockResolvedValueOnce([
      { id: "p1", userId: "u1", verificationExpiresAt: stale },
    ]);
    // The renewal committed in between: the guarded write matches nothing.
    prisma.producerProfile.updateMany.mockResolvedValue({ count: 0 });

    expect(await svc.sweepReminders(NOW, 10)).toBe(0);

    expect(prisma.producerProfile.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.producerProfile.updateMany.mock.calls[0]![0].where).toEqual(
      expect.objectContaining({ verificationExpiresAt: stale }),
    );
    expect(events.emitAsync).not.toHaveBeenCalled();
  });

  it("settles the further reminder on the same cycle only", async () => {
    const { svc, prisma } = make();
    const expiresAt = days(5);
    prisma.producerProfile.findMany.mockResolvedValueOnce([
      { id: "p1", userId: "u1", verificationExpiresAt: expiresAt },
    ]);

    await svc.sweepReminders(NOW, 10);

    expect(prisma.producerProfile.updateMany).toHaveBeenNthCalledWith(2, {
      where: {
        id: "p1",
        verified: true,
        verificationExpiresAt: expiresAt,
        verificationReminder30SentAt: null,
      },
      data: { verificationReminder30SentAt: NOW },
    });
  });
});
