/**
 * Escape LIKE / ILIKE metacharacters (backslash, %, _) so a user's text is
 * matched literally. Prisma's `contains` becomes ILIKE '%q%' without
 * escaping, and raw ILIKE patterns need the same (QA 2026-11-02: "%"
 * matched everyone and "_" any character).
 */
export function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}
