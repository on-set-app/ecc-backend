import type { EventEmitter2 } from "@nestjs/event-emitter";

import type { ScheduleRepository } from "./schedule.repository";
import { ScheduleService } from "./schedule.service";

// =============================================================================
// The three scheduled sweeps.
//
// These are the only notifications nobody triggered, so the properties worth
// pinning are the ones that stop them misbehaving unattended: the stamp lands
// BEFORE the emit, the window is bounded on both ends, and a second run over
// the same data sends nothing.
// =============================================================================

// 2026-09-10 09:00Z → 2026-09-10 in Cairo (UTC+3 in September).
const NOW = new Date("2026-09-10T09:00:00Z");

function shootRow(id: string, addressLine: string | null = null) {
  return {
    id,
    roleId: `role-${id}`,
    role: {
      title: "Lead",
      project: {
        title: "Cairo Nights",
        city: "Cairo",
        addressLine,
        producer: { companyName: "Mizan Studios" },
      },
    },
    talent: { userId: `user-${id}` },
  };
}

function ratingRow(id: string, blockedProducers: string[] = []) {
  return {
    id,
    producerId: "p1",
    role: {
      title: "Lead",
      project: {
        title: "Cairo Nights",
        producer: { companyName: "Mizan Studios" },
      },
    },
    talent: { userId: `user-${id}`, blockedProducers },
  };
}

function makeRepo() {
  return {
    findShootsDueForReminder: jest.fn().mockResolvedValue([]),
    findShootsToday: jest.fn().mockResolvedValue([]),
    findBookingsDueForRatingNudge: jest.fn().mockResolvedValue([]),
    markShootRemindersSent: jest.fn().mockResolvedValue(undefined),
    markShootDayNotified: jest.fn().mockResolvedValue(undefined),
    markRatingRemindersSent: jest.fn().mockResolvedValue(undefined),
  };
}

function makeService(repo = makeRepo()) {
  const events = { emitAsync: jest.fn() };
  const service = new ScheduleService(
    repo as unknown as ScheduleRepository,
    events as unknown as EventEmitter2,
  );
  return { service, repo, events };
}

describe("sweepShootReminders", () => {
  it("queries a one-hour window ending at T+2 days", async () => {
    // Rolling, matched to the hourly cadence. A calendar-day window would
    // fire a whole day's shoots at whatever hour the sweep happened to run.
    const { service, repo } = makeService();

    await service.sweepShootReminders(NOW, 500);

    const [from, to, limit] = repo.findShootsDueForReminder.mock.calls[0];
    expect((to as Date).toISOString()).toBe("2026-09-12T09:00:00.000Z");
    expect((from as Date).toISOString()).toBe("2026-09-12T08:00:00.000Z");
    expect(limit).toBe(500);
  });

  it("stamps BEFORE emitting", async () => {
    // A crash mid-fan-out should lose the rest of one batch, not re-notify
    // everyone next tick. A duplicate lock-screen push is the worse failure.
    const repo = makeRepo();
    repo.findShootsDueForReminder.mockResolvedValue([shootRow("b1")]);
    const order: string[] = [];
    repo.markShootRemindersSent.mockImplementation(async () => {
      order.push("stamp");
    });
    const { service, events } = makeService(repo);
    events.emitAsync.mockImplementation(() => {
      order.push("emit");
      return true;
    });

    await service.sweepShootReminders(NOW, 500);

    expect(order).toEqual(["stamp", "emit"]);
  });

  it("emits one event per booking with the lead time rendered", async () => {
    const repo = makeRepo();
    repo.findShootsDueForReminder.mockResolvedValue([
      shootRow("b1"),
      shootRow("b2"),
    ]);
    const { service, events } = makeService(repo);

    const count = await service.sweepShootReminders(NOW, 500);

    expect(count).toBe(2);
    expect(events.emitAsync).toHaveBeenCalledTimes(2);
    expect(events.emitAsync).toHaveBeenCalledWith(
      "shoot.reminder",
      expect.objectContaining({
        bookingId: "b1",
        recipientUserId: "user-b1",
        leadDays: 2,
      }),
    );
  });

  it("withholds the address two days out", async () => {
    // The reveal rule is about need, and the need is on the day.
    const repo = makeRepo();
    repo.findShootsDueForReminder.mockResolvedValue([
      shootRow("b1", "12 Zamalek St"),
    ]);
    const { service, events } = makeService(repo);

    await service.sweepShootReminders(NOW, 500);

    expect(events.emitAsync).toHaveBeenCalledWith(
      "shoot.reminder",
      expect.objectContaining({ addressLine: null }),
    );
  });

  it("stamps nothing and emits nothing when nothing is due", async () => {
    const { service, repo, events } = makeService();

    expect(await service.sweepShootReminders(NOW, 500)).toBe(0);
    expect(repo.markShootRemindersSent).not.toHaveBeenCalled();
    expect(events.emitAsync).not.toHaveBeenCalled();
  });
});

describe("sweepShootDay", () => {
  it("bounds the query to the platform-time day, not the UTC day", async () => {
    // Cairo is UTC+3 in September, so "today" runs 21:00Z the previous
    // evening to 20:59:59.999Z. A UTC day would send the shoot-day notice
    // three hours into the previous evening.
    const { service, repo } = makeService();

    await service.sweepShootDay(NOW, 500);

    const [from, to] = repo.findShootsToday.mock.calls[0];
    expect((from as Date).toISOString()).toBe("2026-09-09T21:00:00.000Z");
    expect((to as Date).toISOString()).toBe("2026-09-10T20:59:59.999Z");
  });

  it("carries the address when the producer set one", async () => {
    // Every row is an ACCEPTED booking held by the recipient — exactly the
    // audience the reveal rule permits.
    const repo = makeRepo();
    repo.findShootsToday.mockResolvedValue([shootRow("b1", "12 Zamalek St")]);
    const { service, events } = makeService(repo);

    await service.sweepShootDay(NOW, 500);

    expect(events.emitAsync).toHaveBeenCalledWith(
      "shoot.today",
      expect.objectContaining({ addressLine: "12 Zamalek St", city: "Cairo" }),
    );
  });

  it("still fires with a null address, carrying the city instead", async () => {
    const repo = makeRepo();
    repo.findShootsToday.mockResolvedValue([shootRow("b1", null)]);
    const { service, events } = makeService(repo);

    expect(await service.sweepShootDay(NOW, 500)).toBe(1);
    expect(events.emitAsync).toHaveBeenCalledWith(
      "shoot.today",
      expect.objectContaining({ addressLine: null, city: "Cairo" }),
    );
  });

  it("stamps before emitting", async () => {
    const repo = makeRepo();
    repo.findShootsToday.mockResolvedValue([shootRow("b1")]);
    const order: string[] = [];
    repo.markShootDayNotified.mockImplementation(async () => {
      order.push("stamp");
    });
    const { service, events } = makeService(repo);
    events.emitAsync.mockImplementation(() => {
      order.push("emit");
      return true;
    });

    await service.sweepShootDay(NOW, 500);

    expect(order).toEqual(["stamp", "emit"]);
  });
});

describe("sweepRatingReminders", () => {
  it("bounds the completion window on BOTH ends", async () => {
    // Lower bound: a day for the shoot to settle. Upper: two weeks, past
    // which a review is archaeology and the nudge is noise.
    const { service, repo } = makeService();

    await service.sweepRatingReminders(NOW, 500);

    const [from, to] = repo.findBookingsDueForRatingNudge.mock.calls[0];
    expect((to as Date).toISOString()).toBe("2026-09-09T09:00:00.000Z");
    expect((from as Date).toISOString()).toBe("2026-08-27T09:00:00.000Z");
  });

  it("emits one nudge per unrated booking", async () => {
    const repo = makeRepo();
    repo.findBookingsDueForRatingNudge.mockResolvedValue([
      ratingRow("b1"),
      ratingRow("b2"),
    ]);
    const { service, events } = makeService(repo);

    expect(await service.sweepRatingReminders(NOW, 500)).toBe(2);
    expect(events.emitAsync).toHaveBeenCalledWith(
      "rating.reminder",
      expect.objectContaining({ bookingId: "b1", recipientUserId: "user-b1" }),
    );
  });

  it("stamps before emitting", async () => {
    const repo = makeRepo();
    repo.findBookingsDueForRatingNudge.mockResolvedValue([ratingRow("b1")]);
    const order: string[] = [];
    repo.markRatingRemindersSent.mockImplementation(async () => {
      order.push("stamp");
    });
    const { service, events } = makeService(repo);
    events.emitAsync.mockImplementation(() => {
      order.push("emit");
      return true;
    });

    await service.sweepRatingReminders(NOW, 500);

    expect(order).toEqual(["stamp", "emit"]);
  });

  // Round 4 simplification 02: the pair cannot rate while the talent has
  // the producer blocked, so the nudge would lead to BOOKING_CLOSED.
  it("stamps but does not nudge a talent who has blocked the producer", async () => {
    const repo = makeRepo();
    repo.findBookingsDueForRatingNudge.mockResolvedValue([
      ratingRow("b1", ["p1"]),
      ratingRow("b2"),
    ]);
    const { service, events } = makeService(repo);

    await service.sweepRatingReminders(NOW, 500);

    expect(repo.markRatingRemindersSent).toHaveBeenCalledWith(
      ["b1", "b2"],
      NOW,
    );
    expect(events.emitAsync).toHaveBeenCalledTimes(1);
    expect(events.emitAsync).toHaveBeenCalledWith(
      "rating.reminder",
      expect.objectContaining({ bookingId: "b2" }),
    );
  });

  it("does nothing when nothing is due", async () => {
    const { service, repo, events } = makeService();

    expect(await service.sweepRatingReminders(NOW, 500)).toBe(0);
    expect(repo.markRatingRemindersSent).not.toHaveBeenCalled();
    expect(events.emitAsync).not.toHaveBeenCalled();
  });
});

describe("sweep isolation", () => {
  it("uses a separate stamp per sweep so one cannot suppress another", async () => {
    // The reason for three columns instead of one lastNotifiedAt: the T-2
    // reminder and the shoot-day notice fire against the SAME booking, two
    // days apart. A shared stamp would silence the second.
    const repo = makeRepo();
    repo.findShootsDueForReminder.mockResolvedValue([shootRow("b1")]);
    repo.findShootsToday.mockResolvedValue([shootRow("b1")]);
    const { service } = makeService(repo);

    await service.sweepShootReminders(NOW, 500);
    await service.sweepShootDay(NOW, 500);

    expect(repo.markShootRemindersSent).toHaveBeenCalledWith(
      ["b1"],
      NOW,
      expect.any(Date),
    );
    expect(repo.markShootDayNotified).toHaveBeenCalledWith(
      ["b1"],
      NOW,
      expect.any(Date),
    );
  });
});

// =============================================================================
// Production round 1 — separate shoot days (shootMode DAYS). Every listed day
// is a shoot day; gap days are not.
// =============================================================================
describe("separate shoot days", () => {
  it("shoot-day sweep also matches DAYS projects listing today, and re-arms once per day", async () => {
    const { service, repo } = makeService();

    await service.sweepShootDay(NOW, 500);

    const [from, , , options] = repo.findShootsToday.mock.calls[0];
    // NOW is 12:00 Cairo on 2026-09-10.
    expect(options).toEqual({ day: "2026-09-10", restampBefore: from });
  });

  it("re-stamps with the same cutoff it queried with", async () => {
    const repo = makeRepo();
    repo.findShootsToday.mockResolvedValue([shootRow("b1", null)]);
    const { service } = makeService(repo);

    await service.sweepShootDay(NOW, 500);

    const [from] = repo.findShootsToday.mock.calls[0];
    expect(repo.markShootDayNotified).toHaveBeenCalledWith(["b1"], NOW, from);
  });

  it("reminder sweep names the listed day whose start falls in its window", async () => {
    const { service, repo } = makeService();
    const atMidnightWindow = new Date("2026-09-10T00:00:00.000Z");

    await service.sweepShootReminders(atMidnightWindow, 500);

    const options = repo.findShootsDueForReminder.mock.calls[0][3];
    expect(options.day).toBe("2026-09-12");
    expect(options.restampBefore.toISOString()).toBe(
      "2026-09-09T12:00:00.000Z",
    );
  });

  it("reminder sweep names no day when its window holds no day start", async () => {
    const { service, repo } = makeService();

    await service.sweepShootReminders(NOW, 500);

    expect(repo.findShootsDueForReminder.mock.calls[0][3].day).toBeNull();
  });
});
