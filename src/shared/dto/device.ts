import { z } from "zod";

import { DeviceBuildTypeValues, DevicePlatformValues } from "../enums";

// =============================================================================
// Device push token DTOs — Sprint 7.
// -----------------------------------------------------------------------------
// Mobile registers an Expo push token after the user grants notification
// permission. Re-registration is idempotent; the same token gets
// upserted, lastSeenAt bumps. Sign-out should call revoke to mark the
// token dead so a returning-soon user from another account doesn't get
// the previous user's notifications.
// =============================================================================

/**
 * `POST /v1/me/devices` — register or refresh a device push token.
 * Token format is Expo's `ExponentPushToken[...]` for Expo Go +
 * standalone; we accept any non-empty string and let Expo's SDK
 * validate at fan-out time.
 */
export const RegisterDeviceInput = z.object({
  token: z.string().trim().min(1).max(200),
  platform: z.enum(DevicePlatformValues),
  buildType: z.enum(DeviceBuildTypeValues).default("EXPO_GO"),
});
export type RegisterDeviceInput = z.infer<typeof RegisterDeviceInput>;

export const RegisterDeviceResult = z.object({
  ok: z.literal(true),
});
export type RegisterDeviceResult = z.infer<typeof RegisterDeviceResult>;

/**
 * `DELETE /v1/me/devices/:token` — revoke a token (called on sign-out).
 * No body. The path parameter is the URL-encoded token.
 */
export const RevokeDeviceResult = z.object({
  ok: z.literal(true),
});
export type RevokeDeviceResult = z.infer<typeof RevokeDeviceResult>;
