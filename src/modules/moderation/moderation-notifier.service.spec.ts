// PushService imports the ESM-only expo-server-sdk; jest's CommonJS
// transform cannot load it.
jest.mock("expo-server-sdk", () => ({ Expo: class {} }));

import type { PrismaService } from "../../infra/prisma/prisma.service";
import { NotificationSender } from "../notification/notification.sender";
import type { NotificationService } from "../notification/notification.service";
import type { PushService } from "../push/push.service";

import { ModerationNotifier } from "./moderation-notifier.service";

// The notifier only builds requests; rendering, storage and push belong to
// lifecycle's NotificationSender. These tests drive the real sender over
// mocked storage so the request shape and the rendered copy are both pinned.
function make(locale: string) {
  const notifications = { record: jest.fn().mockResolvedValue({}) };
  const push = {
    fanOut: jest.fn().mockResolvedValue({ accepted: 1, revoked: 0 }),
  };
  const prisma = {
    user: { findUnique: jest.fn().mockResolvedValue({ locale }) },
  };
  const sender = new NotificationSender(
    notifications as unknown as NotificationService,
    prisma as unknown as PrismaService,
    push as unknown as PushService,
  );
  const send = jest.spyOn(sender, "send");
  const notifier = new ModerationNotifier(sender);
  return { notifier, notifications, push, send };
}

describe("ModerationNotifier", () => {
  it("delegates to NotificationSender.send with the lifecycle request shape", async () => {
    const { notifier, send } = make("en");

    await notifier.projectRejected("u1", { id: "p1", title: "X" }, "Fees");

    expect(send).toHaveBeenCalledWith({
      type: "PROJECT_REJECTED",
      recipientUserId: "u1",
      tokens: { project: "X", reason: "Fees" },
      subjectType: "project",
      subjectId: "p1",
      actionRoute: "/projects/p1",
    });
  });

  it("renders a hidden project in the owner's locale, stores its tokens and pushes", async () => {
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
        priority: "STANDARD",
        subjectType: "project",
        subjectId: "p1",
        actionRoute: "/projects/p1",
        params: expect.objectContaining({
          subjectType: "PROJECT",
          subjectTitle: "ليالي القاهرة",
        }),
      }),
    );
    expect(row.body).toContain("«ليالي القاهرة»");
    expect(push.fanOut).toHaveBeenCalledTimes(1);
  });

  it("names the profile, not a project, for a talent takedown", async () => {
    const { notifier, notifications } = make("en");
    await notifier.contentRestored("u1", {
      kind: "TALENT_PROFILE",
      talentId: "t1",
    });
    expect(notifications.record.mock.calls[0][0].body).toBe(
      "Your profile is visible again.",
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
        body: "Your message was hidden after a review. Contact support with any questions.",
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
