import { createHash } from "node:crypto";

// =============================================================================
// Generated project type migrations that have SHIPPED (run on a database that
// matters), with the sha256 of their migration.sql. A shipped migration is
// history: its generator and its inputs may move on, so the "committed file
// matches the generator" checks stop regenerating it and only verify that
// nobody edited the file (Prisma would refuse a changed applied migration).
//
// When a generated migration reaches production, add it here in the same PR
// that records the release:  `<folder>: "<sha256 of migration.sql>"`
// (`pnpm data:project-type-import-sql --check` prints the hash).
// =============================================================================

export const SHIPPED_PROJECT_TYPE_MIGRATIONS: Readonly<Record<string, string>> =
  {
    // Production, 2026-12-17 (main f09b6bd: round 4 set 3 + referral).
    "20261216110000_project_types":
      "7f5b9648979e144c986d332ab8f863925b13855c1852c43e5f458134bd1e7875",
  };

export function migrationSha256(sql: string): string {
  return createHash("sha256").update(sql, "utf8").digest("hex");
}

/**
 * `fresh`: equals what the generator writes now. `stale`: it doesn't (run
 * the generator). `frozen`: shipped and untouched. `edited`: shipped and
 * changed since: restore it, never regenerate it.
 */
export type GeneratedMigrationState = "fresh" | "stale" | "frozen" | "edited";

export function generatedMigrationState(
  migration: string,
  committed: string,
  generate: () => string,
  shipped: Readonly<Record<string, string>> = SHIPPED_PROJECT_TYPE_MIGRATIONS,
): GeneratedMigrationState {
  const hash = shipped[migration];
  if (hash !== undefined) {
    return migrationSha256(committed) === hash ? "frozen" : "edited";
  }
  return committed === generate() ? "fresh" : "stale";
}
