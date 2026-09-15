export type LastActiveBucket = "today" | "this_week" | "this_month" | "older";

const DAY_MS = 86_400_000;

export function lastActiveBucket(
  at: Date,
  now: Date = new Date(),
): LastActiveBucket {
  const diff = now.getTime() - at.getTime();
  if (diff < DAY_MS) return "today";
  if (diff < 7 * DAY_MS) return "this_week";
  if (diff < 30 * DAY_MS) return "this_month";
  return "older";
}
