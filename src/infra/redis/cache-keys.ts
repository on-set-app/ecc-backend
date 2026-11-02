// =============================================================================
// Cache key builders + TTLs.
// -----------------------------------------------------------------------------
// Every Redis key used by CacheService consumers is minted here so key
// shapes stay greppable and collision-free. Keys are namespaced by
// concern (`unread:*`) and always end with the owning identity.
// =============================================================================

/**
 * Unread badges are polled by every active client (bell: 60s interval,
 * messages tab on focus). 30s TTL means a badge is never more than 30s
 * stale even if an invalidation is missed, while absorbing nearly all
 * poll traffic.
 */
export const UNREAD_CACHE_TTL_SECONDS = 30;

/**
 * Principal status (deleted / suspended) is read by the auth guards on every
 * request. Writers bust the key, so the TTL only bounds staleness after a
 * missed invalidation (e.g. a Redis blip during the delete transaction).
 */
export const PRINCIPAL_STATUS_TTL_SECONDS = 60;

export const cacheKeys = {
  principalStatus: (userId: string): string => `principal:status:${userId}`,
  revokedFamily: (family: string): string =>
    `principal:revoked-family:${family}`,
  notificationUnread: (userId: string): string => `unread:notif:${userId}`,
  threadUnread: (side: "TALENT" | "PRODUCER", profileId: string): string =>
    `unread:threads:${side}:${profileId}`,
} as const;
