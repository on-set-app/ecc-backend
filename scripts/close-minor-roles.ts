/**
 * Wind down roles and activity for minors (decision 2026-11-02: ON-SET has
 * no minor roles). Idempotent; safe to run again.
 *
 *   pnpm data:close-minor-roles --dry-run   # print what would change
 *   pnpm data:close-minor-roles             # apply, in one transaction
 *
 * Closes live roles targeting under-18s, withdraws open applications by
 * talents under 18, cancels ISSUED offers on those roles (or to minors) and
 * queues ACCEPTED ones for an admin (BookingAttention, MINOR_ROLE). No
 * notifications are sent; see src/modules/project/minor-roles-cleanup.ts.
 */
import { parseArgs } from "node:util";

import { PrismaClient } from "@prisma/client";

import { closeMinorRoles } from "../src/modules/project/minor-roles-cleanup";

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { "dry-run": { type: "boolean", default: false } },
    strict: true,
  });
  const dryRun = values["dry-run"] ?? false;

  const prisma = new PrismaClient();
  try {
    const report = await closeMinorRoles(prisma, { now: new Date(), dryRun });
    const verb = dryRun ? "would" : "did";
    const line = (label: string, ids: readonly string[]): string =>
      `  ${verb} ${label}: ${ids.length}${ids.length ? `\n    ${ids.join("\n    ")}` : ""}`;
    // eslint-disable-next-line no-console
    console.log(
      [
        `[close-minor-roles]${dryRun ? " DRY RUN — nothing written" : ""}`,
        line("close roles", report.rolesClosed),
        line("withdraw applications", report.applicationsWithdrawn),
        line("cancel offers", report.offersCancelled),
        line("flag accepted bookings", report.bookingsFlagged),
      ].join("\n"),
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  // eslint-disable-next-line no-console
  console.error("[close-minor-roles] failed:", err);
  process.exit(1);
});
