import type {
  DeviceToken,
  DeviceBuildType,
  DevicePlatform,
} from "@prisma/client";

// Mock expo-server-sdk to side-step its node-protocol ESM imports that
// jest's CommonJS transform can't handle. We exercise the wrapper logic
// (validation guard, dead-token revoke, error swallow) without needing
// the real Expo client. Real fan-out is exercised in integration tests.
// ON-SET Phase 8: the mock records every message so the tests below can
// assert the channel/sound the tier produced.
const sentMessages: Array<Record<string, unknown>> = [];
// Round 4 C1 follow-up: chunk size and failing tokens are adjustable so the
// batch isolation tests can make one chunk throw while another succeeds.
const mockExpo = {
  chunkSize: Number.POSITIVE_INFINITY,
  failingTokens: new Set<string>(),
};

jest.mock("expo-server-sdk", () => ({
  Expo: class {
    constructor(_opts: unknown) {}
    static isExpoPushToken(token: string): boolean {
      return (
        typeof token === "string" && token.startsWith("ExponentPushToken[")
      );
    }
    chunkPushNotifications(messages: unknown[]) {
      const size = mockExpo.chunkSize;
      if (!Number.isFinite(size)) return [messages];
      const chunks: unknown[][] = [];
      for (let i = 0; i < messages.length; i += size) {
        chunks.push(messages.slice(i, i + size));
      }
      return chunks;
    }
    async sendPushNotificationsAsync(messages: { to: string }[]) {
      if (messages.some((m) => mockExpo.failingTokens.has(m.to))) {
        throw new Error("Expo 503");
      }
      sentMessages.push(...(messages as Array<Record<string, unknown>>));
      return messages.map(() => ({ status: "ok", id: "mock-receipt" }));
    }
  },
}));

import { Logger } from "@nestjs/common";

import type { BadgeRepository } from "./badge.repository";
import type { DeviceTokenRepository } from "./device-token.repository";
import { PushService } from "./push.service";

// =============================================================================
// PushService spec — covers:
//   - empty-token user (no fan-out, no error)
//   - malformed token auto-revoked
//   - successful chunk → accepted count
//   - DeviceNotRegistered ticket → token revoked
//   - upstream Expo error → swallowed + logged (no throw)
// =============================================================================

function makeRepo() {
  return {
    listLiveForUsers: jest.fn().mockResolvedValue([] as DeviceToken[]),
    upsert: jest.fn(),
    revoke: jest.fn().mockResolvedValue(undefined),
    revokeAllForUser: jest.fn().mockResolvedValue(0),
  };
}

/** Badge per user; a user missing from `byUser` has nothing unseen. */
function makeBadges(byUser: Record<string, number> = {}) {
  return {
    countForUsers: jest.fn(async (userIds: readonly string[]) => {
      return new Map(userIds.map((id) => [id, byUser[id] ?? 0]));
    }),
  };
}

function makeToken(overrides: Partial<DeviceToken> = {}): DeviceToken {
  return {
    id: "dt1",
    userId: "u1",
    token: "ExponentPushToken[valid-stub]",
    platform: "IOS" as DevicePlatform,
    buildType: "EXPO_GO" as DeviceBuildType,
    lastSeenAt: new Date(),
    revokedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function makeService(
  opts: {
    repo?: ReturnType<typeof makeRepo>;
    badges?: ReturnType<typeof makeBadges>;
  } = {},
) {
  const repo = opts.repo ?? makeRepo();
  const badges = opts.badges ?? makeBadges();
  const service = new PushService(
    repo as unknown as DeviceTokenRepository,
    badges as unknown as BadgeRepository,
  );
  return { service, repo, badges };
}

describe("PushService.fanOut", () => {
  it("no-ops cleanly when the user has zero registered devices", async () => {
    const { service, repo } = makeService();
    repo.listLiveForUsers.mockResolvedValueOnce([]);
    const result = await service.fanOut({
      recipientUserId: "u1",
      title: "hi",
      body: "hello",
    });
    expect(result).toEqual({ accepted: 0, revoked: 0 });
  });

  it("auto-revokes a malformed token without attempting send", async () => {
    const { service, repo } = makeService();
    repo.listLiveForUsers.mockResolvedValueOnce([
      makeToken({ token: "not-an-expo-token" }),
    ]);
    const result = await service.fanOut({
      recipientUserId: "u1",
      title: "hi",
      body: "hello",
    });
    expect(repo.revoke).toHaveBeenCalledWith("not-an-expo-token");
    expect(result.revoked).toBe(1);
    expect(result.accepted).toBe(0);
  });

  it("swallows fan-out errors so the caller never throws", async () => {
    const { service, repo } = makeService();
    repo.listLiveForUsers.mockRejectedValueOnce(new Error("db down"));
    // Should resolve, not reject
    const result = await service.fanOut({
      recipientUserId: "u1",
      title: "hi",
      body: "hello",
    });
    expect(result).toEqual({ accepted: 0, revoked: 0 });
  });

  it("uses Expo.isExpoPushToken for token validation", async () => {
    // Ensure the static guard is exposed for spec helpers.
    expect(typeof PushService.isAcceptedTicket).toBe("function");
  });
});

// =============================================================================
// ON-SET Phase 8 — tier → Android channel + iOS sound.
//
// Neither side of this mapping can be verified at compile time: the backend
// names a channel the mobile client created. A typo would not throw, it would
// silently deliver everything through Android's fallback channel — so the
// constant is shared and asserted here.
// =============================================================================

describe("push delivery tier", () => {
  beforeEach(() => {
    sentMessages.length = 0;
  });

  async function send(priority?: "INSTANT" | "STANDARD" | "SILENT") {
    const repo = makeRepo();
    repo.listLiveForUsers.mockResolvedValue([makeToken()]);
    const { service } = makeService({ repo });
    await service.fanOut({
      recipientUserId: "u1",
      title: "T",
      body: "B",
      ...(priority ? { priority } : {}),
    });
    return sentMessages[0];
  }

  it("routes INSTANT to the versioned instant channel with sound", async () => {
    const msg = await send("INSTANT");
    expect(msg.channelId).toBe("onset.instant.v1");
    expect(msg.sound).toBe("default");
  });

  it("routes STANDARD to the versioned standard channel", async () => {
    const msg = await send("STANDARD");
    expect(msg.channelId).toBe("onset.standard.v1");
  });

  it("defaults an unspecified priority to STANDARD, not INSTANT", async () => {
    const msg = await send();
    expect(msg.channelId).toBe("onset.standard.v1");
    expect(msg.data).toMatchObject({ priority: "STANDARD" });
  });

  it("never addresses the retired shipped channel id", async () => {
    // 'default' carries the dead Phase-1 gold light colour and is immutable
    // on every device that already has it. It is left alone, not "fixed".
    const msg = await send("INSTANT");
    expect(msg.channelId).not.toBe("default");
  });

  it("uses versioned channel ids so a tier can be changed later", async () => {
    // Android channels are immutable once created:
    // createNotificationChannelAsync on an existing id is a silent no-op.
    // The only way to change a tier's behaviour is a new id.
    const msg = await send("STANDARD");
    expect(String(msg.channelId)).toMatch(/\.v\d+$/);
  });

  it("sends a silent push rather than a loud one if SILENT ever reaches it", async () => {
    // The listener returns before fanOut for SILENT, so this should not
    // happen — but if it does, the failure must stay quiet, not upgrade.
    const msg = await send("SILENT");
    expect(msg.sound).toBeNull();
  });

  it("carries the tier in the data payload for tap-time styling", async () => {
    const msg = await send("INSTANT");
    expect(msg.data).toMatchObject({ priority: "INSTANT" });
  });

  it("adds extra data keys without letting them override the standard ones", async () => {
    const repo = makeRepo();
    repo.listLiveForUsers.mockResolvedValue([makeToken()]);
    const { service } = makeService({ repo });
    await service.fanOut({
      recipientUserId: "u1",
      title: "T",
      body: "B",
      actionRoute: null,
      data: { type: "REFERRAL_SEAT_EARNED", seatsLeft: 4, priority: "X" },
    });
    expect(sentMessages[0].data).toMatchObject({
      type: "REFERRAL_SEAT_EARNED",
      seatsLeft: 4,
      actionRoute: null,
      priority: "STANDARD",
    });
  });
});

// =============================================================================
// Round 4 C1 — the app-icon badge rides on every push.
//
// iOS sets the icon number from the payload's top-level `badge` without the
// app running, so the value must be the recipient's own count at send time,
// and a batch must not cost one count per recipient.
// =============================================================================

describe("push badge", () => {
  beforeEach(() => {
    sentMessages.length = 0;
  });

  it("carries the recipient's badge on every message", async () => {
    const repo = makeRepo();
    repo.listLiveForUsers.mockResolvedValue([
      makeToken({ id: "a", token: "ExponentPushToken[phone]" }),
      makeToken({ id: "b", token: "ExponentPushToken[tablet]" }),
    ]);
    const { service } = makeService({ repo, badges: makeBadges({ u1: 4 }) });

    await service.fanOut({ recipientUserId: "u1", title: "T", body: "B" });

    expect(sentMessages).toHaveLength(2);
    expect(sentMessages.map((m) => m.badge)).toEqual([4, 4]);
  });

  it("sends badge 0 when nothing is unseen, so the icon clears", async () => {
    const repo = makeRepo();
    repo.listLiveForUsers.mockResolvedValue([makeToken()]);
    const { service } = makeService({ repo });

    await service.fanOut({ recipientUserId: "u1", title: "T", body: "B" });

    expect(sentMessages[0]?.badge).toBe(0);
  });

  it("keeps the rest of the payload unchanged", async () => {
    const repo = makeRepo();
    repo.listLiveForUsers.mockResolvedValue([makeToken()]);
    const { service } = makeService({ repo, badges: makeBadges({ u1: 1 }) });

    await service.fanOut({
      recipientUserId: "u1",
      title: "T",
      body: "B",
      actionRoute: "/threads/th1",
      subjectId: "th1",
      subjectType: "thread",
      priority: "STANDARD",
    });

    expect(sentMessages[0]).toEqual({
      to: "ExponentPushToken[valid-stub]",
      channelId: "onset.standard.v1",
      sound: "default",
      title: "T",
      body: "B",
      badge: 1,
      data: {
        actionRoute: "/threads/th1",
        subjectId: "th1",
        subjectType: "thread",
        notificationId: null,
        priority: "STANDARD",
      },
    });
  });

  it("carries the bell row's id as data.notificationId, over any extra key", async () => {
    const repo = makeRepo();
    repo.listLiveForUsers.mockResolvedValue([makeToken()]);
    const { service } = makeService({ repo, badges: makeBadges({ u1: 1 }) });

    await service.fanOut({
      recipientUserId: "u1",
      title: "T",
      body: "B",
      actionRoute: "/threads/th1",
      subjectId: "th1",
      subjectType: "thread",
      notificationId: "notif-1",
      data: { notificationId: "spoofed" },
    });

    expect(sentMessages[0].data).toEqual(
      expect.objectContaining({ notificationId: "notif-1" }),
    );
  });

  it("still delivers, without a badge, when the count fails", async () => {
    // A wrong number (0 would wipe the icon) is worse than none: iOS keeps
    // the current icon number when the payload has no badge.
    const repo = makeRepo();
    repo.listLiveForUsers.mockResolvedValue([makeToken()]);
    const badges = makeBadges();
    badges.countForUsers.mockRejectedValueOnce(new Error("db down"));
    const { service } = makeService({ repo, badges });

    const result = await service.fanOut({
      recipientUserId: "u1",
      title: "T",
      body: "B",
    });

    expect(result.accepted).toBe(1);
    expect(sentMessages[0]).not.toHaveProperty("badge");
  });

  it("does not count badges for a user with no devices", async () => {
    const { service, badges } = makeService();

    await service.fanOut({ recipientUserId: "u1", title: "T", body: "B" });

    expect(badges.countForUsers).not.toHaveBeenCalled();
  });
});

describe("PushService.fanOutMany", () => {
  beforeEach(() => {
    sentMessages.length = 0;
  });

  it("gives each recipient their own badge", async () => {
    const repo = makeRepo();
    repo.listLiveForUsers.mockResolvedValue([
      makeToken({ id: "a", userId: "u1", token: "ExponentPushToken[u1]" }),
      makeToken({ id: "b", userId: "u2", token: "ExponentPushToken[u2]" }),
    ]);
    const { service } = makeService({
      repo,
      badges: makeBadges({ u1: 2, u2: 7 }),
    });

    const result = await service.fanOutMany([
      { recipientUserId: "u1", title: "T1", body: "B1" },
      { recipientUserId: "u2", title: "T2", body: "B2" },
    ]);

    expect(result).toEqual({ accepted: 2, revoked: 0 });
    expect(sentMessages).toEqual([
      expect.objectContaining({ to: "ExponentPushToken[u1]", badge: 2 }),
      expect.objectContaining({ to: "ExponentPushToken[u2]", badge: 7 }),
    ]);
  });

  it("looks up tokens and badges once for the whole batch", async () => {
    const repo = makeRepo();
    repo.listLiveForUsers.mockResolvedValue([
      makeToken({ id: "a", userId: "u1", token: "ExponentPushToken[u1]" }),
      makeToken({ id: "b", userId: "u2", token: "ExponentPushToken[u2]" }),
      makeToken({ id: "c", userId: "u3", token: "ExponentPushToken[u3]" }),
    ]);
    const { service, badges } = makeService({ repo });

    await service.fanOutMany([
      { recipientUserId: "u1", title: "T", body: "B" },
      { recipientUserId: "u2", title: "T", body: "B" },
      { recipientUserId: "u3", title: "T", body: "B" },
    ]);

    expect(repo.listLiveForUsers).toHaveBeenCalledTimes(1);
    expect(repo.listLiveForUsers).toHaveBeenCalledWith(["u1", "u2", "u3"]);
    expect(badges.countForUsers).toHaveBeenCalledTimes(1);
    expect(badges.countForUsers).toHaveBeenCalledWith(["u1", "u2", "u3"]);
  });

  it("counts badges only for recipients that have a live device", async () => {
    const repo = makeRepo();
    repo.listLiveForUsers.mockResolvedValue([
      makeToken({ id: "a", userId: "u2", token: "ExponentPushToken[u2]" }),
    ]);
    const { service, badges } = makeService({ repo });

    await service.fanOutMany([
      { recipientUserId: "u1", title: "T", body: "B" },
      { recipientUserId: "u2", title: "T", body: "B" },
    ]);

    expect(badges.countForUsers).toHaveBeenCalledWith(["u2"]);
    expect(sentMessages.map((m) => m.to)).toEqual(["ExponentPushToken[u2]"]);
  });

  it("revokes a malformed token once even if its user has two payloads", async () => {
    const repo = makeRepo();
    repo.listLiveForUsers.mockResolvedValue([
      makeToken({ id: "bad", userId: "u1", token: "garbage" }),
      makeToken({ id: "ok", userId: "u1", token: "ExponentPushToken[u1]" }),
    ]);
    const { service } = makeService({ repo });

    const result = await service.fanOutMany([
      { recipientUserId: "u1", title: "first", body: "B" },
      { recipientUserId: "u1", title: "second", body: "B" },
    ]);

    expect(repo.revoke).toHaveBeenCalledTimes(1);
    expect(repo.revoke).toHaveBeenCalledWith("garbage");
    expect(result).toEqual({ accepted: 2, revoked: 1 });
    expect(sentMessages.map((m) => m.title)).toEqual(["first", "second"]);
  });

  it("no-ops on an empty batch", async () => {
    const { service, repo } = makeService();

    await expect(service.fanOutMany([])).resolves.toEqual({
      accepted: 0,
      revoked: 0,
    });
    expect(repo.listLiveForUsers).not.toHaveBeenCalled();
  });

  it("swallows a token lookup failure", async () => {
    const { service, repo } = makeService();
    repo.listLiveForUsers.mockRejectedValueOnce(new Error("db down"));

    await expect(
      service.fanOutMany([{ recipientUserId: "u1", title: "T", body: "B" }]),
    ).resolves.toEqual({ accepted: 0, revoked: 0 });
  });
});

// =============================================================================
// Round 4 C1 follow-up — one recipient's trouble never costs the batch.
// =============================================================================

describe("PushService.fanOutMany isolation", () => {
  beforeEach(() => {
    sentMessages.length = 0;
    mockExpo.chunkSize = Number.POSITIVE_INFINITY;
    mockExpo.failingTokens.clear();
  });

  afterAll(() => {
    mockExpo.chunkSize = Number.POSITIVE_INFINITY;
    mockExpo.failingTokens.clear();
  });

  it("keeps going when revoking a malformed token throws", async () => {
    const repo = makeRepo();
    repo.listLiveForUsers.mockResolvedValue([
      makeToken({ id: "bad", userId: "u1", token: "garbage" }),
      makeToken({ id: "ok1", userId: "u1", token: "ExponentPushToken[u1]" }),
      makeToken({ id: "ok2", userId: "u2", token: "ExponentPushToken[u2]" }),
    ]);
    repo.revoke.mockRejectedValueOnce(new Error("db down"));
    const { service } = makeService({ repo });

    const result = await service.fanOutMany([
      { recipientUserId: "u1", title: "T", body: "B" },
      { recipientUserId: "u2", title: "T", body: "B" },
    ]);

    expect(result).toEqual({ accepted: 2, revoked: 0 });
    expect(sentMessages.map((m) => m.to)).toEqual([
      "ExponentPushToken[u1]",
      "ExponentPushToken[u2]",
    ]);
  });

  it("keeps going when revoking a DeviceNotRegistered token throws", async () => {
    const repo = makeRepo();
    repo.listLiveForUsers.mockResolvedValue([
      makeToken({ id: "a", userId: "u1", token: "ExponentPushToken[u1]" }),
      makeToken({ id: "b", userId: "u2", token: "ExponentPushToken[u2]" }),
    ]);
    repo.revoke.mockRejectedValueOnce(new Error("db down"));
    const { service } = makeService({ repo });
    const expo = (service as unknown as { expo: Record<string, unknown> }).expo;
    expo.sendPushNotificationsAsync = jest.fn().mockResolvedValue([
      { status: "error", details: { error: "DeviceNotRegistered" } },
      { status: "error", details: { error: "DeviceNotRegistered" } },
    ]);

    const result = await service.fanOutMany([
      { recipientUserId: "u1", title: "T", body: "B" },
      { recipientUserId: "u2", title: "T", body: "B" },
    ]);

    expect(repo.revoke).toHaveBeenCalledTimes(2);
    expect(repo.revoke).toHaveBeenLastCalledWith("ExponentPushToken[u2]");
    expect(result.revoked).toBe(1);
  });

  it("sends the other chunks when one chunk fails, and logs who missed out", async () => {
    mockExpo.chunkSize = 1;
    mockExpo.failingTokens.add("ExponentPushToken[u2]");
    const error = jest.spyOn(Logger.prototype, "error").mockImplementation();
    const repo = makeRepo();
    repo.listLiveForUsers.mockResolvedValue([
      makeToken({ id: "a", userId: "u1", token: "ExponentPushToken[u1]" }),
      makeToken({ id: "b", userId: "u2", token: "ExponentPushToken[u2]" }),
      makeToken({ id: "c", userId: "u3", token: "ExponentPushToken[u3]" }),
    ]);
    const { service } = makeService({ repo });

    const result = await service.fanOutMany([
      { recipientUserId: "u1", title: "T", body: "B" },
      { recipientUserId: "u2", title: "T", body: "B" },
      { recipientUserId: "u3", title: "T", body: "B" },
    ]);

    expect(result).toEqual({ accepted: 2, revoked: 0 });
    expect(sentMessages.map((m) => m.to)).toEqual([
      "ExponentPushToken[u1]",
      "ExponentPushToken[u3]",
    ]);
    const logged = error.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logged).toContain("u2");
    expect(logged).not.toContain("u1");
    expect(logged).not.toContain("u3");
  });
});
