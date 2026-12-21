/**
 * Recompute every talent's stored readiness (TalentProfile.readyTabs, talent
 * profile phase B4; docs/profile-phase/B4-readiness.md). Idempotent; safe to
 * run again, and alongside live traffic (one small transaction per talent,
 * under the talent lock).
 *
 *   pnpm data:resync-ready-tabs --dry-run   # count, write nothing
 *   pnpm data:resync-ready-tabs             # apply
 *
 * Run it once after B4's migration if B1 went live before B4, and before
 * turning READINESS_MATCH_CAP on. See src/modules/talent/readiness-resync.ts.
 */
import { parseArgs } from "node:util";

import { PrismaClient } from "@prisma/client";

import { resyncAllReadyTabs } from "../src/modules/talent/readiness-resync";

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { "dry-run": { type: "boolean", default: false } },
    strict: true,
  });
  const dryRun = values["dry-run"] ?? false;

  const prisma = new PrismaClient();
  try {
    const report = await resyncAllReadyTabs(prisma, { dryRun });
    // eslint-disable-next-line no-console
    console.log(
      [
        `[resync-ready-tabs]${dryRun ? " DRY RUN — nothing written" : ""}`,
        `  talents scanned: ${report.scanned}`,
        `  readiness ${dryRun ? "that would change" : "changed"}: ${report.changed}`,
      ].join("\n"),
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  // eslint-disable-next-line no-console
  console.error("[resync-ready-tabs] failed:", err);
  process.exit(1);
});
