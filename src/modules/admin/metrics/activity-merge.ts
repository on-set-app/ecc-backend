import type { ActivityFeed, ActivityItem } from "@shared";

function newestFirst(a: ActivityItem, b: ActivityItem): number {
  if (a.at !== b.at) return a.at < b.at ? 1 : -1;
  // Same instant: order by id so the feed does not shuffle between polls.
  if (a.id === b.id) return 0;
  return a.id < b.id ? 1 : -1;
}

/**
 * Merge per-source pages (each already newest first and at most `limit`
 * long) into one page. More may exist when the merge overflowed the limit or
 * any source came back full, since that source may hold older rows still.
 *
 * Paging is by `at` (strictly older than `before`), so rows sharing the exact
 * millisecond of a page's last item can be skipped; acceptable for a feed.
 */
export function mergeActivity(
  sources: readonly (readonly ActivityItem[])[],
  limit: number,
): ActivityFeed {
  const merged = sources.flat().sort(newestFirst);
  const items = merged.slice(0, limit);
  const mayHaveMore =
    merged.length > limit || sources.some((s) => s.length >= limit);
  const last = items[items.length - 1];
  return {
    items,
    nextBefore: mayHaveMore && last ? last.at : null,
  };
}
