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
//         + open threads with at least one unread USER message from the
//           other person
//
// One event counts once.
//
// Chat counts by thread. Every chat message also writes a MESSAGE_RECEIVED
// bell row, and people read chat in the Messages tab. Counting the rows
// would double count every message and count one per message instead of
// one per conversation. So those rows are skipped here (they still count
// in the bell's own `unreadCount`). Reading a thread, or marking all chats
// read, also marks the reader's MESSAGE_RECEIVED rows for it read, so the
// bell list agrees with the chat (MessagingService.markRead / markAllRead).
//
// Everything else counts by bell row. Shortlist and booking events write a
// bell row AND a SYSTEM line in the thread. The bell row
// already counts the event, so SYSTEM lines never count here (owner
// decision, round 4): counting both showed one event as 2, and the icon
// stayed at 1 after the user opened the notification from its push.
// The Messages tab still shows SYSTEM lines as unread
// (MessagingRepository.countUnreadForUser / countUnreadByThread are
// unchanged), so a thread whose only unread line is SYSTEM is unread there
// but not on the icon.
//
// The thread half:
//   - open threads only (closedAt IS NULL);
//   - UX phase B2: for a talent, never the thread of their rejected
//     application (Q1.7: it is 404 to them). It is normally closed already,
//     but the close is written by a listener after the rejection;
//   - a message is unread when it is newer than the viewer's read mark
//     (no mark = everything) and is a USER message the viewer did not send.
// "Did not send" is matched by user id (fromId is not the viewer) instead of
// joining User for its role. A thread has exactly one talent user and one
// producer user, so this is the Messages tab's "from the other side" (a NULL
// fromId from a deleted account counts there too), and without the User
// join Postgres keeps the EXISTS as one index probe per thread instead of
// hash-joining all of Message for a large batch.
//
// Cost: both halves group by user, so N recipients cost two queries, not 2N.
// Indexes used: Notification(userId, readAt); TalentProfile.userId and
// ProducerProfile.userId (unique) → Thread(talentId|producerId, …);
// Message(threadId, createdAt) as a range above the read mark, where EXISTS
// stops at the first unread USER message.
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
    // USER messages only: a SYSTEM line's event already counts through its
    // bell row (see the header). UX phase B6: a message is from the other
    // side by its sender's role, as MessagingRepository.countUnreadByThread
    // decides, so a team member's message on the producer side is not
    // unread for the project's producer.
    const rows = await this.prisma.$queryRaw<ThreadCountRow[]>(Prisma.sql`
      SELECT v."userId" AS "userId", COUNT(*)::int AS "count"
      FROM (
        SELECT tp."userId", th."id" AS "threadId",
               th."talentLastReadAt" AS "readAt", 'TALENT' AS "side"
        FROM "Thread" th
        JOIN "TalentProfile" tp ON tp."id" = th."talentId"
        WHERE tp."userId" IN (${userIds}) AND th."closedAt" IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM "Application" a
            WHERE a."id" = th."applicationId" AND a."status" = 'REJECTED'
          )
        UNION ALL
        SELECT pp."userId", th."id", th."producerLastReadAt", 'PRODUCER'
        FROM "Thread" th
        JOIN "ProducerProfile" pp ON pp."id" = th."producerId"
        WHERE pp."userId" IN (${userIds}) AND th."closedAt" IS NULL
      ) v
      WHERE EXISTS (
        SELECT 1
        FROM "Message" m
        LEFT JOIN "User" f ON f."id" = m."fromId"
        WHERE m."threadId" = v."threadId"
          AND m."createdAt" > COALESCE(v."readAt", '-infinity'::timestamp)
          AND m."kind" = 'USER'
          AND f."role"::text IS DISTINCT FROM v."side"
      )
      GROUP BY v."userId"
    `);
    return rows.map((r) => [r.userId, Number(r.count)]);
  }
}
