// PushService imports the ESM-only expo-server-sdk; jest's CommonJS
// transform cannot load it.
jest.mock("expo-server-sdk", () => ({ Expo: class {} }));

import type { PrismaService } from "../../infra/prisma/prisma.service";
import type { NotificationService } from "../notification/notification.service";
import type { PushService } from "../push/push.service";

import { ModerationNotifier } from "./moderation-notifier.service";

function make(locale: string) {
  const notifications = { record: jest.fn().mockResolvedValue({}) };
  const push = {
    fanOut: jest.fn().mockResolvedValue({ accepted: 1, revoked: 0 }),
  };
  const prisma = {
    user: { findUnique: jest.fn().mockResolvedValue({ locale }) },
  };
  const notifier = new ModerationNotifier(
    notifications as unknown as NotificationService,
    push as unknown as PushService,
    prisma as unknown as PrismaService,
  );
  return { notifier, notifications, push };
}

describe("ModerationNotifier", () => {
  it("renders a hidden project in the owner's locale with the reason", async () => {
    const { notifier, notifications, push } = make("ar");

    await notifier.contentHidden(
      "u1",
      { kind: "PROJECT", projectId: "p1", title: "ليالي القاهرة" },
      "طلب رسوم",
    );

    const row = notifications.record.mock.calls[0][0];
    expect(row).toEqual(
      expect.objectContaining({
        userId: "u1",
        type: "CONTENT_HIDDEN",
        priority: "INSTANT",
        subjectType: "project",
        subjectId: "p1",
        actionRoute: "/projects/p1",
      }),
    );
    expect(row.body).toContain("«ليالي القاهرة»");
    expect(row.body).toContain("طلب رسوم");
    expect(push.fanOut).toHaveBeenCalledTimes(1);
  });

  it("names the profile, not a project, for a talent takedown", async () => {
    const { notifier, notifications } = make("en");
    await notifier.contentRestored("u1", {
      kind: "TALENT_PROFILE",
      talentId: "t1",
    });
    expect(notifications.record.mock.calls[0][0].body).toBe(
      "An admin restored your profile. Others can see it again.",
    );
  });

  it("tells a message author their message was hidden, linking the thread", async () => {
    const { notifier, notifications } = make("en");
    await notifier.contentHidden(
      "u1",
      { kind: "MESSAGE", messageId: "m1", threadId: "th1" },
      "Abusive language",
    );
    expect(notifications.record.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        subjectType: "message",
        subjectId: "m1",
        actionRoute: "/threads/th1",
        body: "An admin hid one of your messages: Abusive language",
      }),
    );
  });

  it("never throws: the decision has already committed", async () => {
    const { notifier, notifications } = make("en");
    notifications.record.mockRejectedValue(new Error("db down"));
    await expect(
      notifier.projectApproved("u1", { id: "p1", title: "X" }),
    ).resolves.toBeUndefined();
  });
});
