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

export const cacheKeys = {
  notificationUnread: (userId: string): string => `unread:notif:${userId}`,
  threadUnread: (side: "TALENT" | "PRODUCER", profileId: string): string =>
    `unread:threads:${side}:${profileId}`,
} as const;
