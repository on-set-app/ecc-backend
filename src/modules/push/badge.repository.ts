import { Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import { NotificationTypes } from "@shared";

import { PrismaService } from "../../infra/prisma/prisma.service";

// =============================================================================
// BadgeRepository — the app-icon badge number (round 4, C1).
// -----------------------------------------------------------------------------
// The server owns the number. It is served on
// GET /v1/notifications/me/unread-count (`badge`) and set as the top-level
// `badge` of every Expo push, so both agree for a given recipient.
//
//   badge = unread bell rows whose type is NOT MESSAGE_RECEIVED
//         + open threads with at least one unread message for the user
//
// ONE source for messages: threads. Every chat message also writes a
// MESSAGE_RECEIVED bell row, but people read chat in the Messages tab, and
// opening a thread moves only the thread's read mark — it never marks those
// bell rows read. Counting the rows would double count every message, leave
// the icon up after the chat was read, and count one per message instead of
// one per conversation. So those rows are skipped here (they still count in
// the bell's own `unreadCount`, which is unchanged).
//
// The thread half uses the Messages tab's rules
// (MessagingRepository.countUnreadForUser / countUnreadByThread):
//   - open threads only (closedAt IS NULL);
//   - a message is unread when it is newer than the viewer's read mark
//     (no mark = everything) and is either a USER message from the other side
//     or a SYSTEM line addressed to the viewer's side.
// "Other side" / "viewer's side" are matched by user id here (fromId is not
// the viewer; toId is the viewer) instead of joining User for its role. A
// thread has exactly one talent user and one producer user, so the two mean
// the same thing (NULL ids from deleted accounts fall out identically), and
// without the User joins Postgres keeps the EXISTS as one index probe per
// thread instead of hash-joining all of Message for a large batch.
// Booking notices are separate items on two surfaces (a bell row AND a SYSTEM
// line in the thread), and the app shows both as unread, so both count.
//
// Cost: both halves group by user, so N recipients cost two queries, not 2N.
// Indexes used: Notification(userId, readAt); TalentProfile.userId and
// ProducerProfile.userId (unique) → Thread(talentId|producerId, …);
// Message(threadId, createdAt) as a range above the read mark, where EXISTS
// stops at the first unread message.
// =============================================================================

interface ThreadCountRow {
  readonly userId: string;
  readonly count: number | bigint;
}

@Injectable()
export class BadgeRepository {
  constructor(private readonly prisma: PrismaService) {}

  async countForUser(userId: string): Promise<number> {
    const badges = await this.countForUsers([userId]);
    return badges.get(userId) ?? 0;
  }

  /** Badge per user. Every requested id is in the map (0 = nothing unseen). */
  async countForUsers(
    userIds: readonly string[],
  ): Promise<Map<string, number>> {
    const ids = [...new Set(userIds)];
    const badges = new Map<string, number>(ids.map((id) => [id, 0]));
    if (ids.length === 0) return badges;
    const [bell, threads] = await Promise.all([
      this.countUnreadBell(ids),
      this.countUnreadThreads(ids),
    ]);
    for (const [id, n] of [...bell, ...threads]) {
      badges.set(id, (badges.get(id) ?? 0) + n);
    }
    return badges;
  }

  private async countUnreadBell(
    ids: readonly string[],
  ): Promise<Array<[string, number]>> {
    const rows = await this.prisma.notification.groupBy({
      by: ["userId"],
      where: {
        userId: { in: [...ids] },
        readAt: null,
        type: { not: NotificationTypes.MessageReceived },
      },
      _count: { _all: true },
    });
    return rows.map((r) => [r.userId, r._count._all]);
  }

  private async countUnreadThreads(
    ids: readonly string[],
  ): Promise<Array<[string, number]>> {
    const userIds = Prisma.join([...ids]);
    // Thread.*LastReadAt and Message.createdAt are both UTC `timestamp`
    // columns, so they compare directly (no JS Date crosses the boundary).
    // `createdAt > COALESCE(mark, -infinity)` rather than `mark IS NULL OR
    // createdAt > mark`, so the probe is a range on Message(threadId,
    // createdAt) covering only messages newer than the read mark.
    const rows = await this.prisma.$queryRaw<ThreadCountRow[]>(Prisma.sql`
      SELECT v."userId" AS "userId", COUNT(*)::int AS "count"
      FROM (
        SELECT tp."userId", th."id" AS "threadId",
               th."talentLastReadAt" AS "readAt"
        FROM "Thread" th
        JOIN "TalentProfile" tp ON tp."id" = th."talentId"
        WHERE tp."userId" IN (${userIds}) AND th."closedAt" IS NULL
        UNION ALL
        SELECT pp."userId", th."id", th."producerLastReadAt"
        FROM "Thread" th
        JOIN "ProducerProfile" pp ON pp."id" = th."producerId"
        WHERE pp."userId" IN (${userIds}) AND th."closedAt" IS NULL
      ) v
      WHERE EXISTS (
        SELECT 1
        FROM "Message" m
        WHERE m."threadId" = v."threadId"
          AND m."createdAt" > COALESCE(v."readAt", '-infinity'::timestamp)
          AND (
            (m."kind" = 'USER' AND m."fromId" IS DISTINCT FROM v."userId")
            OR (m."kind" = 'SYSTEM' AND m."toId" = v."userId")
          )
      )
      GROUP BY v."userId"
    `);
    return rows.map((r) => [r.userId, Number(r.count)]);
  }
}
