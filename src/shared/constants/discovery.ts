// =============================================================================
// Discovery constants (ON-SET Phase 7) — mirrored to the mobile tree.
// -----------------------------------------------------------------------------
// The thresholds both sides need to agree on: what counts as a strong match,
// how far back best-match sorting can see, and when a deadline turns urgent.
// The scoring model itself is backend-only (shared/matching/role-match.ts) —
// the client never recomputes a score, it renders the one it was given.
// =============================================================================

/**
 * Match tiers. A role at or above STRONG renders the strong chip, at or
 * above GOOD the good chip, and **below GOOD renders nothing at all**.
 *
 * The absent third tier is deliberate. A "weak match" label tells a talent
 * not to apply for a role they may be perfect for on an axis the scorer
 * cannot see — a director's eye, a look, a reference the brief never spelled
 * out. The scorer knows six facts about a person. It does not get to
 * discourage them.
 */
export const MATCH_TIER_STRONG = 85;
export const MATCH_TIER_GOOD = 70;

/**
 * How many open roles best-match sorting scores per request.
 *
 * `matchPct` is computed per request against the requesting talent — it is
 * not a column, so it cannot be keyset-paginated. Best-match therefore ranks
 * within a bounded window of the newest N open roles rather than the whole
 * table. When the window fills, the response says so (`truncated: true`)
 * instead of pretending the feed ended.
 *
 * Raise this, or move to a stored score column, when the count of open roles
 * routinely exceeds it — at that point older roles become unreachable by
 * best-match and the truncation stops being an edge case.
 */
export const DISCOVER_MATCH_CANDIDATE_LIMIT = 200;

/**
 * A deadline this close renders in the warning tone. Two days is the point
 * where "I'll do it later" stops being true.
 */
export const DEADLINE_WARN_DAYS = 2;

/** Free-text search bounds. Below 2 characters the query matches everything. */
export const DISCOVER_QUERY_MIN_LENGTH = 2;
export const DISCOVER_QUERY_MAX_LENGTH = 80;
