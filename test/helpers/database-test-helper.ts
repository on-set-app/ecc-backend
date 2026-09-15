import { PrismaClient } from "@prisma/client";

let singleton: PrismaClient | undefined;

export function getTestPrisma(): PrismaClient {
  if (!singleton) {
    singleton = new PrismaClient({
      datasources: { db: { url: process.env.DATABASE_URL! } },
    });
  }
  return singleton;
}

/**
 * Run `fn` inside a transaction that is always rolled back.
 * Prisma throws at the end of the block to trigger rollback — callers must not
 * rely on commit side effects.
 */
export async function withRollback<T>(
  fn: (tx: PrismaClient) => Promise<T>,
): Promise<T> {
  const prisma = getTestPrisma();
  const ROLLBACK = Symbol("rollback");
  let result: T;
  try {
    await prisma.$transaction(async (tx) => {
      result = await fn(tx as unknown as PrismaClient);
      throw ROLLBACK;
    });
  } catch (err) {
    if (err !== ROLLBACK) throw err;
  }
  // @ts-expect-error — result assigned inside the transaction before rollback
  return result;
}

export async function disconnectTestPrisma(): Promise<void> {
  if (singleton) {
    await singleton.$disconnect();
    singleton = undefined;
  }
}
