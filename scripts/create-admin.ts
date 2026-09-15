/**
 * Create (or rotate the password of) a back-office admin.
 *
 *   pnpm admin:create --email ops@example.com --name "Ops Lead"
 *   pnpm admin:create --email ops@example.com --name "Ops Lead" --password '...'
 *   pnpm admin:create --email ops@example.com --reset-password
 *
 * Deliberately a script, not an endpoint: it needs DATABASE_URL and a
 * shell on the server. The password is printed exactly once.
 */
import { parseArgs } from "node:util";

import { PrismaClient } from "@prisma/client";

import { provisionAdmin } from "../src/modules/admin/provisioning/admin-provisioning";

function usage(): never {
  // eslint-disable-next-line no-console
  console.error(
    "usage: pnpm admin:create --email <email> [--name <full name>] [--password <pw>] [--reset-password]",
  );
  process.exit(2);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      email: { type: "string" },
      name: { type: "string" },
      password: { type: "string" },
      "reset-password": { type: "boolean", default: false },
    },
    strict: true,
  });

  if (!values.email) usage();
  if (!values.name && !values["reset-password"]) usage();

  const prisma = new PrismaClient();
  try {
    const result = await provisionAdmin(prisma, {
      email: values.email,
      fullName: values.name ?? "",
      password: values.password,
      resetPassword: values["reset-password"],
    });
    // eslint-disable-next-line no-console
    console.log(
      [
        `[admin:create] ${result.created ? "created" : "password reset for"} ${result.email} (id ${result.id})`,
        `[admin:create] password: ${result.password}`,
        "[admin:create] hand this over out-of-band; it is not stored and will not be shown again.",
      ].join("\n"),
    );
  } finally {
    await prisma.$disconnect();
  }
}

void main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(
    "[admin:create] failed:",
    err instanceof Error ? err.message : err,
  );
  process.exit(1);
});
