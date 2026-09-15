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
   * ON-SET Phase 8 delivery tier. Decides the Android channel and the iOS
   * sound. Optional so older call sites keep compiling, and absent means
   * STANDARD — the tier that pushes but does not shout.
   *
   * SILENT never arrives here: the listener returns before fanOut. If one
   * ever does, `soundFor` still resolves it to a silent push rather than
   * upgrading it, so the failure stays quiet in the safe direction.
   */
  readonly priority?: NotificationPriority;
}

@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);
  private readonly expo: Expo;

  constructor(private readonly devices: DeviceTokenRepository) {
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
  async fanOut(
    payload: PushPayload,
  ): Promise<{ accepted: number; revoked: number }> {
    let accepted = 0;
    let revoked = 0;
    try {
      const tokens = await this.devices.listLiveForUser(
        payload.recipientUserId,
      );
      if (tokens.length === 0) {
        return { accepted, revoked };
      }

      // Build messages — filter out tokens Expo's own validator
      // rejects. Invalid tokens get auto-revoked so we don't keep
      // trying.
      const priority = payload.priority ?? NotificationPriorities.Standard;
      const messages: ExpoPushMessage[] = [];
      const tokensToSend: string[] = [];
      for (const t of tokens) {
        if (!Expo.isExpoPushToken(t.token)) {
          this.logger.warn(`Revoking malformed push token (id=${t.id})`);
          await this.devices.revoke(t.token);
          revoked++;
          continue;
        }
        messages.push({
          to: t.token,
          // ON-SET Phase 8. `channelId` is Android-only and ignored by iOS;
          // `sound` is what iOS reads. Sending both on every message is
          // correct rather than lazy — Expo routes each platform to the
          // field it understands, and branching on the token's platform
          // here would duplicate a decision Expo already makes.
          channelId: ANDROID_CHANNEL_IDS[priority],
          sound: IOS_NOTIFICATION_SOUNDS[priority],
          title: payload.title,
          body: payload.body,
          data: {
            actionRoute: payload.actionRoute ?? null,
            subjectId: payload.subjectId ?? null,
            subjectType: payload.subjectType ?? null,
            // Carried so a tapped push can style consistently with the bell
            // row it corresponds to.
            priority,
          },
          // Tap → mobile reads `data.actionRoute` and routes via
          // Expo Router.
        });
        tokensToSend.push(t.token);
      }

      if (messages.length === 0) {
        return { accepted, revoked };
      }

      // Chunk into Expo's recommended batch size (≤100 messages).
      const chunks = this.expo.chunkPushNotifications(messages);
      for (const chunk of chunks) {
        try {
          const tickets = await this.expo.sendPushNotificationsAsync(chunk);
          accepted += this.countAccepted(tickets);
          // Inspect tickets for DeviceNotRegistered errors — happens when
          // user uninstalled the app or revoked permission. Revoke the
          // matching token so future fan-outs skip it.
          await this.handleTicketErrors(tickets, chunk).then((r) => {
            revoked += r;
          });
        } catch (err) {
          this.logger.error(
            `Push chunk failed (size=${chunk.length}): ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }
    } catch (err) {
      this.logger.error(
        `fanOut failed for user ${payload.recipientUserId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
    return { accepted, revoked };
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
          if (typeof targetToken === "string") {
            await this.devices.revoke(targetToken);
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
