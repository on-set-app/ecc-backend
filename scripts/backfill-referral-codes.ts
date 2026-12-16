/**
 * Give every existing adult talent with a live profile a PERSONAL referral
 * code (talent referral program, docs/referral/BACKEND.md). Minors and
 * accounts with no talent profile get none. Idempotent; safe to run again.
 *
 *   pnpm data:backfill-referral-codes --dry-run   # count, write nothing
 *   pnpm data:backfill-referral-codes             # apply
 *
 * Run it before the owner turns the referral switch on, so every talent
 * already has a code to share. See src/modules/referral/referral-backfill.ts.
 */
import { parseArgs } from "node:util";

import { PrismaClient } from "@prisma/client";

import { backfillPersonalReferralCodes } from "../src/modules/referral/referral-backfill";

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { "dry-run": { type: "boolean", default: false } },
    strict: true,
  });
  const dryRun = values["dry-run"] ?? false;

  const prisma = new PrismaClient();
  try {
    const report = await backfillPersonalReferralCodes(prisma, { dryRun });
    // eslint-disable-next-line no-console
    console.log(
      [
        `[backfill-referral-codes]${dryRun ? " DRY RUN — nothing written" : ""}`,
        `  talents without a code: ${report.missing}`,
        `  codes created: ${report.created}`,
      ].join("\n"),
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  // eslint-disable-next-line no-console
  console.error("[backfill-referral-codes] failed:", err);
  process.exit(1);
});
