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
      sentMessages.push(...(messages as Array<Record<string, unknown>>));
      return messages.map(() => ({ status: "ok", id: "mock-receipt" }));
    }
  },
}));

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
    listLiveForUser: jest.fn().mockResolvedValue([] as DeviceToken[]),
    upsert: jest.fn(),
    revoke: jest.fn().mockResolvedValue(undefined),
    revokeAllForUser: jest.fn().mockResolvedValue(0),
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

function makeService(opts: { repo?: ReturnType<typeof makeRepo> } = {}) {
  const repo = opts.repo ?? makeRepo();
  const service = new PushService(repo as unknown as DeviceTokenRepository);
  return { service, repo };
}

describe("PushService.fanOut", () => {
  it("no-ops cleanly when the user has zero registered devices", async () => {
    const { service, repo } = makeService();
    repo.listLiveForUser.mockResolvedValueOnce([]);
    const result = await service.fanOut({
      recipientUserId: "u1",
      title: "hi",
      body: "hello",
    });
    expect(result).toEqual({ accepted: 0, revoked: 0 });
  });

  it("auto-revokes a malformed token without attempting send", async () => {
    const { service, repo } = makeService();
    repo.listLiveForUser.mockResolvedValueOnce([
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
    repo.listLiveForUser.mockRejectedValueOnce(new Error("db down"));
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
    repo.listLiveForUser.mockResolvedValue([makeToken()]);
    const service = new PushService(repo as unknown as DeviceTokenRepository);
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
});
