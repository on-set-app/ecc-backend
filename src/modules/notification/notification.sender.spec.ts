// PushService imports the ESM-only expo-server-sdk; jest's CommonJS
// transform cannot load it.
jest.mock("expo-server-sdk", () => ({ Expo: class {} }));

import type { PrismaService } from "../../infra/prisma/prisma.service";
import type { PushService } from "../push/push.service";

import {
  NotificationSender,
  type SendNotificationArgs,
} from "./notification.sender";
import type { NotificationService } from "./notification.service";

// =============================================================================
// NotificationSender spec — the batch path (round 4 C1).
// -----------------------------------------------------------------------------
// sendMany is for one event that notifies many people. It must:
//   - write every row BEFORE the push, so each push's badge counts its row;
//   - hand the whole batch to ONE fan-out (tokens and badges in grouped
//     queries, not one count per recipient);
//   - keep the single path's isolation: one recipient's failure never drops
//     the others.
// =============================================================================

function make() {
  const order: string[] = [];
  const notifications = {
    record: jest.fn(async (row: { userId: string }) => {
      order.push(`record:${row.userId}`);
      return {};
    }),
  };
  const push = {
    fanOut: jest.fn().mockResolvedValue({ accepted: 1, revoked: 0 }),
    fanOutMany: jest.fn(async (payloads: readonly unknown[]) => {
      order.push(`push:${payloads.length}`);
      return { accepted: payloads.length, revoked: 0 };
    }),
  };
  const prisma = {
    user: {
      findUnique: jest.fn().mockResolvedValue({ locale: "en" }),
      findMany: jest.fn().mockResolvedValue([
        { id: "u1", locale: "en" },
        { id: "u2", locale: "ar" },
      ]),
    },
  };
  const sender = new NotificationSender(
    notifications as unknown as NotificationService,
    prisma as unknown as PrismaService,
    push as unknown as PushService,
  );
  return { sender, notifications, push, prisma, order };
}

function datesChanged(userId: string): SendNotificationArgs {
  return {
    type: "PROJECT_DATES_CHANGED",
    recipientUserId: userId,
    tokens: { project: "Cairo Nights", producer: "Mizan Studios" },
    subjectType: "application",
    subjectId: `app-${userId}`,
    actionRoute: `/applications/app-${userId}`,
  };
}

describe("NotificationSender.sendMany", () => {
  it("writes every row first, then pushes the whole batch once", async () => {
    const { sender, push, order } = make();

    await sender.sendMany([datesChanged("u1"), datesChanged("u2")]);

    expect(order).toEqual(["record:u1", "record:u2", "push:2"]);
    expect(push.fanOut).not.toHaveBeenCalled();
    expect(push.fanOutMany).toHaveBeenCalledWith([
      expect.objectContaining({
        recipientUserId: "u1",
        priority: "INSTANT",
        actionRoute: "/applications/app-u1",
        subjectType: "application",
        subjectId: "app-u1",
      }),
      expect.objectContaining({ recipientUserId: "u2" }),
    ]);
  });

  it("reads every recipient's locale in one query and renders in it", async () => {
    const { sender, prisma, notifications, push } = make();

    await sender.sendMany([datesChanged("u1"), datesChanged("u2")]);

    expect(prisma.user.findMany).toHaveBeenCalledTimes(1);
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    const [en, ar] = notifications.record.mock.calls.map(
      (c) => c[0] as unknown as { title: string },
    );
    expect(en?.title).not.toEqual(ar?.title);
    const pushed = push.fanOutMany.mock.calls[0]?.[0] as Array<{
      title: string;
    }>;
    expect(pushed[0]?.title).toBe(en?.title);
    expect(pushed[1]?.title).toBe(ar?.title);
  });

  it("still notifies the others when one row fails to write", async () => {
    const { sender, notifications, push } = make();
    notifications.record.mockRejectedValueOnce(new Error("insert failed"));

    await sender.sendMany([datesChanged("u1"), datesChanged("u2")]);

    expect(notifications.record).toHaveBeenCalledTimes(2);
    expect(push.fanOutMany).toHaveBeenCalledWith([
      expect.objectContaining({ recipientUserId: "u2" }),
    ]);
  });

  it("stores SILENT rows but leaves them out of the push", async () => {
    const { sender, notifications, push } = make();

    await sender.sendMany([
      { ...datesChanged("u1"), type: "ROLE_MATCHED" },
      datesChanged("u2"),
    ]);

    expect(notifications.record).toHaveBeenCalledTimes(2);
    expect(push.fanOutMany).toHaveBeenCalledWith([
      expect.objectContaining({ recipientUserId: "u2" }),
    ]);
  });

  it("does nothing for an empty batch", async () => {
    const { sender, prisma, push } = make();

    await sender.sendMany([]);

    expect(prisma.user.findMany).not.toHaveBeenCalled();
    expect(push.fanOutMany).not.toHaveBeenCalled();
  });

  it("never throws, even when the locale lookup fails", async () => {
    const { sender, prisma, push } = make();
    prisma.user.findMany.mockRejectedValueOnce(new Error("db down"));

    await expect(
      sender.sendMany([datesChanged("u1")]),
    ).resolves.toBeUndefined();
    expect(push.fanOutMany).not.toHaveBeenCalled();
  });
});

describe("NotificationSender.send", () => {
  it("writes the row before pushing, so the push's badge counts it", async () => {
    const { sender, notifications, push } = make();
    const order: string[] = [];
    notifications.record.mockImplementationOnce(async () => {
      order.push("record");
      return {};
    });
    push.fanOut.mockImplementationOnce(async () => {
      order.push("push");
      return { accepted: 1, revoked: 0 };
    });

    await sender.send(datesChanged("u1"));

    expect(order).toEqual(["record", "push"]);
  });
});
