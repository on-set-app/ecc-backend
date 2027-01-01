// =============================================================================
// Cache key builders + TTLs.
// -----------------------------------------------------------------------------
// Every key used by CacheService consumers is minted here so key shapes stay
// greppable and collision-free. Keys are namespaced by
// concern (`unread:*`) and always end with the owning identity.
// =============================================================================

/**
 * Unread badges are polled by every active client (bell: 60s interval,
 * messages tab on focus). The cache is per instance, so a write on one
 * instance does not clear another's copy: 15s bounds that staleness while
 * still absorbing most poll traffic.
 */
export const UNREAD_CACHE_TTL_SECONDS = 15;

/**
 * Principal status (deleted / suspended) is read by the auth guards on every
 * request. Writers bust the key on their own instance; the cache is per
 * instance, so the TTL bounds how long another instance can still let a
 * just-suspended or just-deleted account act.
 */
export const PRINCIPAL_STATUS_TTL_SECONDS = 10;

/**
 * How long "this session family is not revoked" is trusted before Postgres is
 * asked again — i.e. how long a logout can take to reach other instances.
 */
export const REVOKED_FAMILY_NEGATIVE_TTL_SECONDS = 10;

export const cacheKeys = {
  principalStatus: (userId: string): string => `principal:status:${userId}`,
  revokedFamily: (family: string): string =>
    `principal:revoked-family:${family}`,
  notificationUnread: (userId: string): string => `unread:notif:${userId}`,
  /** Round 4 C1 app-icon badge (bell minus messages + unread chat threads). */
  appBadge: (userId: string): string => `unread:badge:${userId}`,
  threadUnread: (side: "TALENT" | "PRODUCER", profileId: string): string =>
    `unread:threads:${side}:${profileId}`,
  /**
   * Update 5: the Messages tab number (chats with something unread), next to
   * `threadUnread` (unread messages). MessagingService drops both together.
   */
  threadUnreadChats: (side: "TALENT" | "PRODUCER", profileId: string): string =>
    `unread:chats:${side}:${profileId}`,
} as const;
