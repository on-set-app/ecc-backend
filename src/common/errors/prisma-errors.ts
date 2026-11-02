import { Prisma } from "@prisma/client";

/**
 * True when a write lost to a unique constraint, partial unique indexes
 * included (Postgres reports both as 23505, which Prisma surfaces as P2002).
 * Services use this to turn the loser of a race into a specific 409 rather
 * than the global filter's generic CONFLICT.
 */
export function isUniqueViolation(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002"
  );
}
