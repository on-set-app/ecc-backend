import { Injectable, Logger } from "@nestjs/common";
import {
  Expo,
  type ExpoPushMessage,
  type ExpoPushSuccessTicket,
  type ExpoPushTicket,
} from "expo-server-sdk";

import {
  ANDROID_CHANNEL_IDS,
  IOS_NOTIFICATION_SOUNDS,
  NotificationPriorities,
  type NotificationPriority,
} from "@shared";

import { BadgeRepository } from "./badge.repository";
import { DeviceTokenRepository } from "./device-token.repository";

// =============================================================================
// PushService — Sprint 7.
// -----------------------------------------------------------------------------
// Fans out a notification payload to every live device token registered
// for the recipient user. Wraps `expo-server-sdk` to handle:
//   - Token validation (Expo.isExpoPushToken)
//   - Chunking into ≤100-message batches
//   - Receipt-driven revocation of dead tokens (DeviceNotRegistered)
//
// All paths are best-effort: PushService never throws to the caller.
// The bell row in NotificationService.record() is the source of truth;
// push is a transient delivery channel layered on top.
//
// Round 4 C1: every message carries the recipient's app-icon `badge`
// (BadgeRepository), counted at send time; fanOutMany batches tokens and
// badges for a multi-recipient event.
//
// UX phase B8: an account that switched push off (User.pushEnabled) has no
// tokens as far as fan-out is concerned: DeviceTokenRepository.listLiveForUsers
// leaves them out in the same query, so nothing is sent to it while the rest
// of a batch goes out as usual.
//
// Sprint 7 scope:
//   ✅ Send chunk with retry on rate-limit
//   ✅ Revoke tokens that Expo confirms are dead
//   ⏳ Receipt polling (DeviceNotRegistered detection on tickets only,
//      not full /v2/push/getReceipts polling — that's a Sprint 8 cron job)
// =============================================================================

export interface PushPayload {
  readonly recipientUserId: string;
  readonly title: string;
  readonly body: string;
  /**
   * Routed via the Expo `data` field — mobile reads this on
   * notification tap to deep-link via Expo Router. Mirrors the
   * existing Notification.actionRoute column.
   */
  readonly actionRoute?: string | null;
  /**
   * Notification subject id — gives mobile enough context to refresh
   * a specific application/booking/thread on tap without an extra
   * round-trip. Optional.
   */
  readonly subjectId?: string;
  readonly subjectType?: string;
  /**
   * The bell row this push stands for (Notification.id). A tapped push lets
   * the app mark that row read (POST /v1/notifications/:id/read). Absent
   * for a push with no bell row; older builds ignore it.
   */
  readonly notificationId?: string;
  /**
   * ON-SET Phase 8 delivery tier. Decides the Android channel and the iOS
   * sound. Optional so older call sites keep compiling, and absent means
   * STANDARD — the tier that pushes but does not shout.
   *
   * SILENT never arrives here: the listener returns before fanOut. If one
   * ever does, `soundFor` still resolves it to a silent push rather than
   * upgrading it, so the failure stays quiet in the safe direction.
   */
  readonly priority?: NotificationPriority;
  /** Extra `data` keys; the standard keys above always win. */
  readonly data?: Readonly<Record<string, string | number | boolean>>;
}

/** Tallies for one fan-out call. Mutable while the call runs. */
interface FanOutResult {
  accepted: number;
  revoked: number;
}

@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);
  private readonly expo: Expo;

  constructor(
    private readonly devices: DeviceTokenRepository,
    private readonly badges: BadgeRepository,
  ) {
    // No access token needed for Expo Go's experience-level pushes.
    // For standalone EAS builds a `EXPO_ACCESS_TOKEN` env can be set
    // and passed through; absent → SDK uses unauthenticated push API
    // (still works for owned projects).
    this.expo = new Expo({
      accessToken: process.env.EXPO_ACCESS_TOKEN,
    });
  }

  /**
   * Send `payload` to every live device token of the recipient user.
   * Returns the number of tokens successfully delivered to (best-effort
   * — Expo's tickets are async; "delivered" here means "accepted by
   * Expo's queue", not "actually arrived on the device").
   *
   * Errors are caught + logged; never propagate. The bell row already
   * landed before this is called, so a push failure must not undo
   * the domain-level effect.
   */
  fanOut(payload: PushPayload): Promise<FanOutResult> {
    return this.fanOutMany([payload]);
  }

  /**
   * fanOut for many payloads at once (one event notifying N people). Tokens
   * come from one query and badges from one grouped count for the whole
   * batch, instead of one of each per recipient, and the messages share
   * Expo chunks.
   *
   * Round 4 C1: every message carries the recipient's app-icon `badge`,
   * counted HERE, at send time. Callers write the bell row first
   * (NotificationSender awaits record() before fanning out), so the count
   * already includes the row this push is about.
   */
  async fanOutMany(payloads: readonly PushPayload[]): Promise<FanOutResult> {
    const result: FanOutResult = { accepted: 0, revoked: 0 };
    if (payloads.length === 0) return result;
    try {
      const userIds = [...new Set(payloads.map((p) => p.recipientUserId))];
      const tokens = await this.liveTokensByUser(userIds, result);
      if (tokens.size === 0) return result;
      const badges = await this.badgesFor([...tokens.keys()]);
      const messages = payloads.flatMap((payload) =>
        (tokens.get(payload.recipientUserId) ?? []).map((to) =>
          this.toMessage(payload, to, badges.get(payload.recipientUserId)),
        ),
      );
      await this.sendChunks(messages, recipientsByToken(tokens), result);
    } catch (err) {
      this.logger.error(
        `fanOut failed for ${payloads.length} payload(s), first user ${
          payloads[0].recipientUserId
        }: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return result;
  }

  // ---------------------------------------------------------------------------
  // Fan-out steps
  // ---------------------------------------------------------------------------

  /**
   * Live tokens grouped by user, minus the ones Expo's own validator
   * rejects. Invalid tokens get auto-revoked so we don't keep trying.
   */
  private async liveTokensByUser(
    userIds: readonly string[],
    result: FanOutResult,
  ): Promise<Map<string, string[]>> {
    const byUser = new Map<string, string[]>();
    for (const t of await this.devices.listLiveForUsers(userIds)) {
      if (!Expo.isExpoPushToken(t.token)) {
        this.logger.warn(`Revoking malformed push token (id=${t.id})`);
        if (await this.tryRevoke(t.token)) result.revoked++;
        continue;
      }
      byUser.set(t.userId, [...(byUser.get(t.userId) ?? []), t.token]);
    }
    return byUser;
  }

  /**
   * Badges for the recipients that have a device. A failed count must not
   * cost the push itself, and no number beats a wrong one: a payload
   * without `badge` leaves the icon as it is, while a guessed 0 would wipe
   * it. So on failure the map is empty and messages go out without it.
   */
  private async badgesFor(
    userIds: readonly string[],
  ): Promise<ReadonlyMap<string, number>> {
    try {
      return await this.badges.countForUsers(userIds);
    } catch (err) {
      this.logger.warn(
        `Badge count failed; pushing without badge: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return new Map();
    }
  }

  private toMessage(
    payload: PushPayload,
    to: string,
    badge: number | undefined,
  ): ExpoPushMessage {
    const priority = payload.priority ?? NotificationPriorities.Standard;
    return {
      to,
      // ON-SET Phase 8. `channelId` is Android-only and ignored by iOS;
      // `sound` is what iOS reads. Sending both on every message is
      // correct rather than lazy — Expo routes each platform to the
      // field it understands, and branching on the token's platform
      // here would duplicate a decision Expo already makes.
      channelId: ANDROID_CHANNEL_IDS[priority],
      sound: IOS_NOTIFICATION_SOUNDS[priority],
      title: payload.title,
      body: payload.body,
      // Round 4 C1: the app-icon number, set by iOS on arrival even while
      // the app is closed. Same value GET /notifications/me/unread-count
      // returns as `badge`.
      ...(badge !== undefined ? { badge } : {}),
      data: {
        ...payload.data,
        actionRoute: payload.actionRoute ?? null,
        subjectId: payload.subjectId ?? null,
        subjectType: payload.subjectType ?? null,
        notificationId: payload.notificationId ?? null,
        // Carried so a tapped push can style consistently with the bell
        // row it corresponds to.
        priority,
      },
      // Tap → mobile reads `data.actionRoute` and routes via
      // Expo Router.
    };
  }

  /**
   * Chunk into Expo's recommended batch size (≤100 messages) and send. A
   * failed chunk is logged with the users it was for and the next chunk
   * still goes out: in a batch, one bad chunk must not cost everyone else.
   */
  private async sendChunks(
    messages: ExpoPushMessage[],
    recipients: ReadonlyMap<string, string>,
    result: FanOutResult,
  ): Promise<void> {
    if (messages.length === 0) return;
    for (const chunk of this.expo.chunkPushNotifications(messages)) {
      try {
        const tickets = await this.expo.sendPushNotificationsAsync(chunk);
        result.accepted += this.countAccepted(tickets);
        // Inspect tickets for DeviceNotRegistered errors — happens when
        // user uninstalled the app or revoked permission. Revoke the
        // matching token so future fan-outs skip it.
        result.revoked += await this.handleTicketErrors(tickets, chunk);
      } catch (err) {
        this.logger.error(
          `Push chunk failed (size=${chunk.length}, users ${chunkUsers(
            chunk,
            recipients,
          )}): ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  /**
   * Revoke one token; false if the write failed. A failed revoke is logged
   * and skipped so it never aborts the rest of a fan-out: the token stays
   * live and is retried on the next send.
   */
  private async tryRevoke(token: string): Promise<boolean> {
    try {
      await this.devices.revoke(token);
      return true;
    } catch (err) {
      this.logger.warn(
        `Could not revoke push token ending in ${token.slice(-8)}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  private countAccepted(tickets: readonly ExpoPushTicket[]): number {
    let n = 0;
    for (const ticket of tickets) {
      if (ticket.status === "ok") n++;
    }
    return n;
  }

  /**
   * Walk tickets in lockstep with the chunk we sent. Expo guarantees
   * tickets are returned in the same order as the input messages. For
   * any ticket with status='error' and details.error='DeviceNotRegistered',
   * revoke the corresponding token.
   *
   * Returns the count of tokens revoked.
   */
  private async handleTicketErrors(
    tickets: readonly ExpoPushTicket[],
    chunk: readonly ExpoPushMessage[],
  ): Promise<number> {
    let revoked = 0;
    for (let i = 0; i < tickets.length; i++) {
      const ticket = tickets[i];
      if (ticket.status === "error") {
        const errCode = ticket.details?.error;
        if (errCode === "DeviceNotRegistered") {
          const message = chunk[i];
          const targetToken = Array.isArray(message.to)
            ? message.to[0]
            : message.to;
          if (
            typeof targetToken === "string" &&
            (await this.tryRevoke(targetToken))
          ) {
            revoked++;
            this.logger.log(
              `Revoked DeviceNotRegistered token ending in ${targetToken.slice(
                -8,
              )}`,
            );
          }
        } else {
          // Other error codes (MessageTooBig, MessageRateExceeded,
          // MismatchSenderId, etc.) — log + continue. Don't revoke,
          // they're transient or fixable upstream.
          this.logger.warn(
            `Push ticket error: ${ticket.message ?? errCode ?? "unknown"}`,
          );
        }
      }
    }
    return revoked;
  }

  // For tests: surface the success ticket type guard so spec helpers
  // can build mock tickets without depending on Expo internals.
  static isAcceptedTicket(t: ExpoPushTicket): t is ExpoPushSuccessTicket {
    return t.status === "ok";
  }
}

/** token → user, for naming who a failed chunk was for. */
function recipientsByToken(
  tokens: ReadonlyMap<string, readonly string[]>,
): Map<string, string> {
  const byToken = new Map<string, string>();
  for (const [userId, list] of tokens) {
    for (const token of list) byToken.set(token, userId);
  }
  return byToken;
}

function chunkUsers(
  chunk: readonly ExpoPushMessage[],
  recipients: ReadonlyMap<string, string>,
): string {
  const users = new Set<string>();
  for (const message of chunk) {
    for (const to of Array.isArray(message.to) ? message.to : [message.to]) {
      users.add(recipients.get(to) ?? "unknown");
    }
  }
  return [...users].join(",");
}
