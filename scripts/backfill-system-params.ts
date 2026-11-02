/**
 * Give legacy SYSTEM chat lines their template tokens (QA 2026-11-02, N-9).
 * Idempotent; safe to run again.
 *
 *   pnpm data:backfill-system-params --dry-run   # count, write nothing
 *   pnpm data:backfill-system-params             # apply
 *
 * Rows whose tokens can be recovered from the thread get them, so each side
 * reads its own line again; the rest are stamped neutral. See
 * src/modules/messaging/system-params-backfill.ts.
 */
import { parseArgs } from "node:util";

import { PrismaClient } from "@prisma/client";

import { backfillSystemParams } from "../src/modules/messaging/system-params-backfill";

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { "dry-run": { type: "boolean", default: false } },
    strict: true,
  });
  const dryRun = values["dry-run"] ?? false;

  const prisma = new PrismaClient();
  try {
    const report = await backfillSystemParams(prisma, { dryRun });
    const verb = dryRun ? "would" : "did";
    const rows = Object.entries(report.byEvent)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(
        ([event, [inf, neu]]) =>
          `    ${event}: ${inf} inferred, ${neu} neutral`,
      );
    // eslint-disable-next-line no-console
    console.log(
      [
        `[backfill-system-params]${dryRun ? " DRY RUN — nothing written" : ""}`,
        `  ${verb} infer tokens for ${report.inferred} rows`,
        `  ${verb} mark ${report.neutral} rows neutral`,
        ...rows,
      ].join("\n"),
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  // eslint-disable-next-line no-console
  console.error("[backfill-system-params] failed:", err);
  process.exit(1);
});
