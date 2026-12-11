import { Logger } from "@nestjs/common";
import type { Notification } from "@prisma/client";

import { NotFoundError } from "../../common/errors/app-error";
import type { CacheService } from "../../infra/cache/cache.service";
import type { BadgeRepository } from "../push/badge.repository";

import type { NotificationRepository } from "./notification.repository";
import { NotificationService } from "./notification.service";

// =============================================================================
// NotificationService spec — covers list pagination, ownership 404,
// idempotent mark-as-read, and unread count round-trip.
// =============================================================================

function makeRepo() {
  return {
    findByIdForUser: jest.fn(),
    listForUser: jest.fn(),
    countUnread: jest.fn().mockResolvedValue(0),
    create: jest.fn(),
    markAsRead: jest.fn(),
    markAllAsRead: jest.fn(),
    findUserLocale: jest.fn().mockResolvedValue("en"),
  };
}

function makeRow(overrides: Partial<Notification> = {}): Notification {
  return {
    id: "n1",
    userId: "u1",
    type: "BOOKING_ISSUED",
    title: "New booking offer",
    body: "Mizan offered you Lead on Cairo Nights.",
    subjectType: "booking",
    subjectId: "b1",
    actionRoute: "/bookings/b1",
    priority: "STANDARD",
    params: null,
    readAt: null,
    createdAt: new Date("2026-01-01T10:00:00Z"),
    ...overrides,
  };
}

// Pass-through cache: getOrSet always misses (invokes the loader) so the
// existing repo expectations keep holding; invalidations stay observable.
function makeCache() {
  return {
    getOrSet: jest.fn(
      (_key: string, _ttl: number, loader: () => Promise<unknown>) => loader(),
    ),
    invalidate: jest.fn().mockResolvedValue(undefined),
  };
}

function makeBadges() {
  return { countForUser: jest.fn().mockResolvedValue(0) };
}

function makeService() {
  const repo = makeRepo();
  const cache = makeCache();
  const badges = makeBadges();
  const service = new NotificationService(
    repo as unknown as NotificationRepository,
    cache as unknown as CacheService,
    badges as unknown as BadgeRepository,
  );
  return { service, repo, cache, badges };
}

describe("NotificationService.list", () => {
  it("returns items + unreadCount + null cursor for an empty feed", async () => {
    const { service, repo } = makeService();
    repo.listForUser.mockResolvedValueOnce([]);
    repo.countUnread.mockResolvedValueOnce(0);
    const result = await service.list("u1", { limit: 20 });
    expect(result).toEqual({ items: [], unreadCount: 0, nextCursor: null });
  });

  it("paginates correctly when more rows exist", async () => {
    const { service, repo } = makeService();
    repo.listForUser.mockResolvedValueOnce([
      makeRow({ id: "n1" }),
      makeRow({ id: "n2" }),
      makeRow({ id: "n3" }),
    ]);
    repo.countUnread.mockResolvedValueOnce(7);
    const result = await service.list("u1", { limit: 2 });
    expect(result.items).toHaveLength(2);
    expect(result.unreadCount).toBe(7);
    expect(result.nextCursor).not.toBeNull();
  });

  it("always returns the canonical unread count even when unread=true filter is on", async () => {
    const { service, repo } = makeService();
    repo.listForUser.mockResolvedValueOnce([makeRow({ id: "n1" })]);
    repo.countUnread.mockResolvedValueOnce(12);
    const result = await service.list("u1", { unread: true, limit: 20 });
    expect(result.unreadCount).toBe(12);
    expect(repo.listForUser).toHaveBeenCalledWith(
      "u1",
      expect.objectContaining({ unreadOnly: true }),
    );
  });
});

describe("NotificationService.markAsRead", () => {
  it("throws NotFoundError when the notification belongs to another user", async () => {
    const { service, repo } = makeService();
    repo.findByIdForUser.mockResolvedValueOnce(null);
    await expect(service.markAsRead("u1", "n-foreign")).rejects.toThrow(
      NotFoundError,
    );
  });

  it("returns existing row idempotently when already read", async () => {
    const { service, repo } = makeService();
    const alreadyRead = makeRow({ readAt: new Date("2026-01-02") });
    repo.findByIdForUser.mockResolvedValueOnce(alreadyRead);
    const result = await service.markAsRead("u1", "n1");
    expect(result.readAt).toBe("2026-01-02T00:00:00.000Z");
    expect(repo.markAsRead).not.toHaveBeenCalled();
  });

  it("flips unread → read and returns the updated row", async () => {
    const { service, repo } = makeService();
    repo.findByIdForUser.mockResolvedValueOnce(makeRow());
    repo.markAsRead.mockResolvedValueOnce(
      makeRow({ readAt: new Date("2026-01-02") }),
    );
    const result = await service.markAsRead("u1", "n1");
    expect(result.readAt).not.toBeNull();
  });
});

describe("NotificationService.markAllAsRead", () => {
  it("returns the count of flipped rows", async () => {
    const { service, repo } = makeService();
    repo.markAllAsRead.mockResolvedValueOnce(4);
    const result = await service.markAllAsRead("u1");
    expect(result.updatedCount).toBe(4);
  });
});

describe("NotificationService.unreadCount", () => {
  it("returns the bell count and the app-icon badge", async () => {
    const { service, repo, badges } = makeService();
    repo.countUnread.mockResolvedValueOnce(3);
    badges.countForUser.mockResolvedValueOnce(2);
    const result = await service.unreadCount("u1");
    expect(result).toEqual({ unreadCount: 3, badge: 2 });
    expect(badges.countForUser).toHaveBeenCalledWith("u1");
  });

  // Round 4 C1 follow-up: round-3 builds read only `unreadCount`, so a badge
  // failure must not cost them the endpoint.
  it("still answers when the badge count fails, with the bell count as badge", async () => {
    const { service, repo, badges } = makeService();
    repo.countUnread.mockResolvedValueOnce(4);
    badges.countForUser.mockRejectedValueOnce(new Error("db down"));
    const warn = jest.spyOn(Logger.prototype, "warn").mockImplementation();

    const result = await service.unreadCount("u1");

    expect(result).toEqual({ unreadCount: 4, badge: 4 });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("u1"));
  });

  it("returns badge 0 alongside an empty bell when the badge count fails", async () => {
    const { service, badges } = makeService();
    badges.countForUser.mockRejectedValueOnce(new Error("db down"));
    jest.spyOn(Logger.prototype, "warn").mockImplementation();

    await expect(service.unreadCount("u1")).resolves.toEqual({
      unreadCount: 0,
      badge: 0,
    });
  });

  it("serves the badge cache-aside under its own per-user key", async () => {
    const { service, cache } = makeService();
    await service.unreadCount("u1");
    expect(cache.getOrSet).toHaveBeenCalledWith(
      "unread:badge:u1",
      expect.any(Number),
      expect.any(Function),
    );
  });
});

// Round 4 C1: every write that changes the bell changes the badge too.
describe("NotificationService badge cache invalidation", () => {
  it("drops the badge with the bell count on record()", async () => {
    const { service, repo, cache } = makeService();
    repo.create.mockResolvedValueOnce(makeRow());
    await service.record({
      userId: "u1",
      type: "BOOKING_ISSUED",
      priority: "INSTANT",
      title: "t",
      body: "b",
      subjectType: "booking",
      subjectId: "b1",
    });
    expect(cache.invalidate).toHaveBeenCalledWith(
      "unread:notif:u1",
      "unread:badge:u1",
    );
  });

  it("drops the badge on markAsRead", async () => {
    const { service, repo, cache } = makeService();
    repo.findByIdForUser.mockResolvedValueOnce(makeRow());
    repo.markAsRead.mockResolvedValueOnce(
      makeRow({ readAt: new Date("2026-01-02") }),
    );
    await service.markAsRead("u1", "n1");
    expect(cache.invalidate).toHaveBeenCalledWith(
      "unread:notif:u1",
      "unread:badge:u1",
    );
  });

  it("drops the badge on markAllAsRead", async () => {
    const { service, cache } = makeService();
    await service.markAllAsRead("u1");
    expect(cache.invalidate).toHaveBeenCalledWith(
      "unread:notif:u1",
      "unread:badge:u1",
    );
  });
});

describe("NotificationService.record", () => {
  it("persists the notification and returns the projected view", async () => {
    const { service, repo } = makeService();
    repo.create.mockResolvedValueOnce(makeRow({ type: "BOOKING_ACCEPTED" }));
    const result = await service.record({
      userId: "u1",
      type: "BOOKING_ACCEPTED",
      priority: "INSTANT",
      title: "Booking accepted",
      body: "Mario accepted your booking for Lead.",
      subjectType: "booking",
      subjectId: "b1",
      actionRoute: "/applications/a1",
    });
    expect(result.type).toBe("BOOKING_ACCEPTED");
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ type: "BOOKING_ACCEPTED" }),
    );
  });
});

describe("NotificationService — read-time locale rendering", () => {
  it("re-renders a row with params in the reader's current locale", async () => {
    const { service, repo } = makeService();
    // Written while the user ran the app in Arabic…
    repo.listForUser.mockResolvedValueOnce([
      makeRow({
        title: "عرض حجز جديد",
        body: "عرض من ميزان لدور بطولة في مشروع ليالي.",
        params: { producer: "Mizan", role: "Lead", project: "Cairo Nights" },
      }),
    ]);
    // …and read after switching to English.
    repo.findUserLocale.mockResolvedValueOnce("en");
    const result = await service.list("u1", { limit: 20 });
    expect(result.items[0]?.title).toBe("New booking offer");
    expect(result.items[0]?.body).toContain("Mizan");
    expect(result.items[0]?.body).toContain("Cairo Nights");
  });

  it("keeps the stored title/body for rows written without params", async () => {
    const { service, repo } = makeService();
    repo.listForUser.mockResolvedValueOnce([makeRow()]);
    repo.findUserLocale.mockResolvedValueOnce("ar");
    const result = await service.list("u1", { limit: 20 });
    expect(result.items[0]?.title).toBe("New booking offer");
  });

  it("passes params through to the repository on record()", async () => {
    const { service, repo } = makeService();
    repo.create.mockResolvedValueOnce(makeRow({ params: { role: "Lead" } }));
    await service.record({
      userId: "u1",
      type: "BOOKING_ISSUED",
      priority: "INSTANT",
      title: "t",
      body: "b",
      subjectType: "booking",
      subjectId: "b1",
      params: { role: "Lead" },
    });
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({ params: { role: "Lead" } }),
    );
  });
});
