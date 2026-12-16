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

/** Postgres SQLSTATEs where the whole transaction may simply run again. */
const RETRYABLE_SQLSTATES: ReadonlySet<string> = new Set([
  "40P01", // deadlock_detected
  "40001", // serialization_failure
]);

/** Prisma's own "write conflict or deadlock, please retry". */
const PRISMA_TRANSACTION_CONFLICT = "P2034";
/** Prisma's "raw query failed"; meta.code holds the SQLSTATE. */
const PRISMA_RAW_QUERY_FAILED = "P2010";
/**
 * A model query that Postgres aborted arrives as an unknown request error
 * whose message embeds the connector's `PostgresError { code: "40P01", … }`
 * (checked against Prisma 5.22).
 */
const CONNECTOR_SQLSTATE = /PostgresError \{ code: "([0-9A-Z]{5})"/;

/**
 * True when Postgres aborted the transaction as a deadlock victim or for a
 * serialization failure. Nothing it wrote survives, so running the whole
 * transaction once more is safe.
 */
export function isTransactionConflict(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === PRISMA_TRANSACTION_CONFLICT) return true;
    if (err.code !== PRISMA_RAW_QUERY_FAILED) return false;
    const sqlState = (err.meta as { code?: unknown } | undefined)?.code;
    return typeof sqlState === "string" && RETRYABLE_SQLSTATES.has(sqlState);
  }
  if (err instanceof Prisma.PrismaClientUnknownRequestError) {
    const sqlState = CONNECTOR_SQLSTATE.exec(err.message)?.[1];
    return sqlState !== undefined && RETRYABLE_SQLSTATES.has(sqlState);
  }
  return false;
}
