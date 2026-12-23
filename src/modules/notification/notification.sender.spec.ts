// PushService imports the ESM-only expo-server-sdk; jest's CommonJS
// transform cannot load it.
jest.mock("expo-server-sdk", () => ({ Expo: class {} }));

import { EventEmitter2 } from "@nestjs/event-emitter";

import { emitSettled } from "../../common/events/emit-settled";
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
      return { id: `notif-${row.userId}` };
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

  it("still writes and pushes every row, in the default locale, when the locale lookup fails", async () => {
    // A locale is cosmetic; the notification is not. Rows store their tokens
    // and re-render in the reader's language at read time anyway.
    const { sender, prisma, notifications, push } = make();
    prisma.user.findMany.mockRejectedValueOnce(new Error("db down"));

    await expect(
      sender.sendMany([datesChanged("u1"), datesChanged("u2")]),
    ).resolves.toBeUndefined();

    expect(notifications.record).toHaveBeenCalledTimes(2);
    const titles = notifications.record.mock.calls.map(
      (c) => (c[0] as unknown as { title: string }).title,
    );
    // Both rendered in the default (English) copy, the same for each.
    expect(titles[0]).toBe(titles[1]);
    expect(push.fanOutMany).toHaveBeenCalledWith([
      expect.objectContaining({ recipientUserId: "u1" }),
      expect.objectContaining({ recipientUserId: "u2" }),
    ]);
  });

  it("matches the default locale the single path falls back to", async () => {
    const single = make();
    single.prisma.user.findUnique.mockResolvedValueOnce(null);
    await single.sender.send(datesChanged("u1"));

    const batch = make();
    batch.prisma.user.findMany.mockRejectedValueOnce(new Error("db down"));
    await batch.sender.sendMany([datesChanged("u1")]);

    const title = (m: ReturnType<typeof make>) =>
      (
        m.notifications.record.mock.calls[0]?.[0] as unknown as {
          title: string;
        }
      ).title;
    expect(title(batch)).toBe(title(single));
  });
});

// Round 4 C1 follow-up: emitAsync runs listeners concurrently, so a push sent
// from inside a listener could count the badge before another listener wrote
// the thread it should include. Inside an event the push waits for the event
// to settle; the row itself is still written immediately.
describe("NotificationSender inside a domain event", () => {
  it("writes the row at once but pushes only after every listener finished", async () => {
    const { sender, push, order } = make();
    const events = new EventEmitter2();
    let notifierDone!: () => void;
    const gate = new Promise<void>((resolve) => (notifierDone = resolve));
    events.on("application.shortlisted", async () => {
      await sender.send(datesChanged("u1"));
      notifierDone();
    });
    events.on("application.shortlisted", async () => {
      await gate;
      order.push("thread written");
    });
    push.fanOut.mockImplementationOnce(async () => {
      order.push("push");
      return { accepted: 1, revoked: 0 };
    });

    await emitSettled(events, "application.shortlisted", {});

    expect(order).toEqual(["record:u1", "thread written", "push"]);
  });

  it("defers the batch push the same way", async () => {
    const { sender, order } = make();
    const events = new EventEmitter2();
    let notifierDone!: () => void;
    const gate = new Promise<void>((resolve) => (notifierDone = resolve));
    events.on("project.dates_changed", async () => {
      await sender.sendMany([datesChanged("u1"), datesChanged("u2")]);
      notifierDone();
    });
    events.on("project.dates_changed", async () => {
      await gate;
      order.push("side effect");
    });

    await emitSettled(events, "project.dates_changed", {});

    expect(order).toEqual(["record:u1", "record:u2", "side effect", "push:2"]);
  });
});

describe("NotificationSender.send", () => {
  it("writes the row before pushing, so the push's badge counts it", async () => {
    const { sender, notifications, push } = make();
    const order: string[] = [];
    notifications.record.mockImplementationOnce(async () => {
      order.push("record");
      return { id: "notif-u1" };
    });
    push.fanOut.mockImplementationOnce(async () => {
      order.push("push");
      return { accepted: 1, revoked: 0 };
    });

    await sender.send(datesChanged("u1"));

    expect(order).toEqual(["record", "push"]);
  });

  it("puts the stored row's id in the push, so a tap can mark it read", async () => {
    const { sender, push } = make();

    await sender.send(datesChanged("u1"));

    expect(push.fanOut).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientUserId: "u1",
        notificationId: "notif-u1",
      }),
    );
  });
});

describe("NotificationSender push ids", () => {
  it("gives each push in a batch its own row's id", async () => {
    const { sender, push } = make();

    await sender.sendMany([datesChanged("u1"), datesChanged("u2")]);

    const [payloads] = push.fanOutMany.mock.calls[0] as [
      { recipientUserId: string; notificationId?: string }[],
    ];
    expect(payloads.map((p) => [p.recipientUserId, p.notificationId])).toEqual([
      ["u1", "notif-u1"],
      ["u2", "notif-u2"],
    ]);
  });
});
