import { Prisma } from "@prisma/client";

import { isTransactionConflict, isUniqueViolation } from "./prisma-errors";

const CLIENT_VERSION = "5.22.0";

function known(code: string, meta?: Record<string, unknown>) {
  return new Prisma.PrismaClientKnownRequestError("failed", {
    code,
    clientVersion: CLIENT_VERSION,
    meta,
  });
}

/** The shape Prisma 5.22 gives a model query that Postgres aborted. */
function connectorError(sqlState: string) {
  return new Prisma.PrismaClientUnknownRequestError(
    "Error occurred during query execution:\n" +
      `ConnectorError(ConnectorError { user_facing_error: None, kind: QueryError(PostgresError { code: "${sqlState}", message: "deadlock detected", severity: "ERROR" }), transient: false })`,
    { clientVersion: CLIENT_VERSION },
  );
}

describe("isUniqueViolation", () => {
  it("is true for P2002 only", () => {
    expect(isUniqueViolation(known("P2002"))).toBe(true);
    expect(isUniqueViolation(known("P2025"))).toBe(false);
    expect(isUniqueViolation(new Error("P2002"))).toBe(false);
  });
});

describe("isTransactionConflict", () => {
  it("is true for Prisma's write-conflict-or-deadlock code", () => {
    expect(isTransactionConflict(known("P2034"))).toBe(true);
  });

  it("is true for a raw query aborted as a deadlock or serialization failure", () => {
    expect(isTransactionConflict(known("P2010", { code: "40P01" }))).toBe(true);
    expect(isTransactionConflict(known("P2010", { code: "40001" }))).toBe(true);
  });

  it("is true for a model query aborted as a deadlock or serialization failure", () => {
    expect(isTransactionConflict(connectorError("40P01"))).toBe(true);
    expect(isTransactionConflict(connectorError("40001"))).toBe(true);
  });

  it("is false for any other failure", () => {
    expect(isTransactionConflict(known("P2010", { code: "23505" }))).toBe(
      false,
    );
    expect(isTransactionConflict(known("P2010"))).toBe(false);
    expect(isTransactionConflict(known("P2002"))).toBe(false);
    expect(isTransactionConflict(connectorError("23503"))).toBe(false);
    expect(isTransactionConflict(new Error("40P01"))).toBe(false);
    expect(isTransactionConflict(undefined)).toBe(false);
  });
});
