// =============================================================================
// Stand-in for `expo-server-sdk` in integration and e2e runs.
// -----------------------------------------------------------------------------
// expo-server-sdk@6 is pure ESM ("type": "module", no CommonJS entry), so
// Jest's CommonJS transform cannot require it. Importing AppModule pulls it in
// transitively — app.module → notification.module → push.module → push.service
// — which meant three of the four integration suites failed to load at all,
// and with them the only tests that prove the API boots and serves a request.
//
// Mapped in via `moduleNameMapper` in the integration and e2e Jest configs.
// Unit specs are untouched: they declare their own inline `jest.mock` and
// those still win, including the one in push.service.spec.ts that records
// messages to assert on the channel and sound each tier produces.
//
// This is a stub, not a mock with expectations. It exists so the rest of the
// application is exercised for real; nothing here should be asserted against.
// Push delivery itself is not integration-tested — it would mean calling
// Expo's servers.
// =============================================================================

export interface ExpoPushMessage {
  to: string;
  [key: string]: unknown;
}

export interface ExpoPushSuccessTicket {
  status: "ok";
  id: string;
}

export interface ExpoPushErrorTicket {
  status: "error";
  message: string;
  details?: { error?: string };
}

export type ExpoPushTicket = ExpoPushSuccessTicket | ExpoPushErrorTicket;

/** Expo's real token format, which the production validator also requires. */
const EXPO_TOKEN_RE = /^Expo(nent)?PushToken\[[^\]]+\]$/;

export class Expo {
  constructor(_options: { accessToken?: string } = {}) {}

  /** Mirrors the real validator closely enough that a malformed token in a
   *  fixture is still rejected, and the revoke path still gets exercised. */
  static isExpoPushToken(token: unknown): boolean {
    return typeof token === "string" && EXPO_TOKEN_RE.test(token);
  }

  /** The real client splits at 100; keeping that bound means a fixture large
   *  enough to chunk chunks here too. */
  chunkPushNotifications(messages: ExpoPushMessage[]): ExpoPushMessage[][] {
    const CHUNK = 100;
    const out: ExpoPushMessage[][] = [];
    for (let i = 0; i < messages.length; i += CHUNK) {
      out.push(messages.slice(i, i + CHUNK));
    }
    return out;
  }

  /** Accepts everything. No network. */
  sendPushNotificationsAsync(
    messages: ExpoPushMessage[],
  ): Promise<ExpoPushTicket[]> {
    return Promise.resolve(
      messages.map((_, i) => ({
        status: "ok" as const,
        id: `stub-ticket-${i}`,
      })),
    );
  }
}
