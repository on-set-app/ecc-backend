import type { Prisma } from "@prisma/client";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TalentBlockRepository } from "../../src/modules/talent/block/talent-block.repository";
import { TalentBlockFixtures } from "../helpers/talent-block-fixtures";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// Round 4 set 3 (D, decision 7) — a block racing a producer on the same rows.
// -----------------------------------------------------------------------------
// The interleavings are forced, not left to timing: a test transaction takes
// the Application lock first, waits until the block is queued behind it (as
// pg_stat_activity shows), and only then makes its next move.
//
//   1. An offer issued mid-block (BookingRepository.issueInTransaction's two
//      statements: lock the Application, insert the Booking). The insert's
//      foreign-key check takes FOR KEY SHARE on the talent row; the block
//      holds that row FOR NO KEY UPDATE, which lets it through. Both finish,
//      first time, and the block declines the new offer.
//   2. A true deadlock (a writer that, holding the Application, then wants
//      the talent row). Postgres aborts the block, the earlier waiter; the
//      block runs once more and finishes after the writer commits.
// =============================================================================

const PHONE_PREFIX = "+2010778319";
/** The block's pair-application lock, as pg_stat_activity shows it. */
const BLOCK_APPLICATION_LOCK = "%FOR UPDATE OF a%";
const QUEUE_WAIT_MS = 5_000;
const POLL_MS = 20;
const TX_OPTIONS = { timeout: 20_000, maxWait: 5_000 };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("integration — talent block under concurrency (round 4 set 3)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let redis: RedisService;
  let repo: TalentBlockRepository;
  let seed: TalentBlockFixtures;

  /** A talent with one SHORTLISTED application on the producer's project. */
  async function shortlisted() {
    const talent = await seed.talent();
    const producer = await seed.producer();
    const role = await seed.project(producer.profileId, "Cairo Nights");
    const app = await seed.apply(role.roleId, talent.profileId, "SHORTLISTED");
    return { talent, producer, app };
  }

  async function waitUntilBlockQueues(): Promise<void> {
    const deadline = Date.now() + QUEUE_WAIT_MS;
    while (Date.now() < deadline) {
      const [row] = await prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid()
          AND wait_event_type = 'Lock' AND query LIKE ${BLOCK_APPLICATION_LOCK}`;
      if (row.n > 0) return;
      await sleep(POLL_MS);
    }
    throw new Error("the block never queued behind the application lock");
  }

  /**
   * Holds the Application lock, starts the block, waits until the block is
   * queued behind it, then runs `next` in the same transaction.
   */
  async function raceBlock<T>(
    applicationId: string,
    startBlock: () => Promise<{ status: number; body: unknown }>,
    next: (tx: Prisma.TransactionClient) => Promise<T>,
  ) {
    let block!: Promise<{ status: number; body: unknown }>;
    const other = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT "status" FROM "Application" WHERE "id" = ${applicationId} FOR UPDATE`;
      block = startBlock();
      await waitUntilBlockQueues();
      return next(tx);
    }, TX_OPTIONS);
    const [otherResult, blockResult] = await Promise.allSettled([
      other,
      other.then(
        () => block,
        () => block,
      ),
    ]);
    return { otherResult, blockResult };
  }

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    redis = ctx.app.get(RedisService);
    repo = ctx.app.get(TalentBlockRepository);
    seed = new TalentBlockFixtures(ctx.app, PHONE_PREFIX);
  });

  afterAll(async () => {
    await seed.cleanup();
    await ctx.close();
  });

  beforeEach(async () => {
    await redis.getClient().flushdb();
    await seed.cleanup();
  });

  afterEach(() => jest.restoreAllMocks());

  it("lets an offer issued mid-block finish, and declines it, without a deadlock", async () => {
    const { talent, producer, app } = await shortlisted();
    const runs = jest.spyOn(repo, "block");

    const { otherResult, blockResult } = await raceBlock(
      app.id,
      () => seed.block(talent, { producerId: producer.profileId }).then(),
      (tx) =>
        tx.booking.create({
          data: {
            applicationId: app.id,
            roleId: app.roleId,
            talentId: talent.profileId,
            producerId: producer.profileId,
            agreedPayStatus: "PAID",
            agreedPayAmountEgp: 5000,
          },
        }),
    );

    expect(otherResult.status).toBe("fulfilled");
    expect(blockResult).toMatchObject({
      status: "fulfilled",
      value: {
        status: 200,
        body: { withdrawnApplications: 1, declinedBookings: 1 },
      },
    });
    // First time through: no deadlock, so no second run.
    expect(runs).toHaveBeenCalledTimes(1);
    const offer = await prisma.booking.findFirstOrThrow({
      where: { applicationId: app.id },
    });
    expect(offer.status).toBe("DECLINED");
  });

  it("runs the block once more when Postgres picks it as a deadlock victim", async () => {
    const { talent, producer, app } = await shortlisted();
    const runs = jest.spyOn(repo, "block");

    const { otherResult, blockResult } = await raceBlock(
      app.id,
      () => seed.block(talent, { producerId: producer.profileId }).then(),
      // Holding the Application, now wanting the talent row the block holds.
      (tx) => tx.$queryRaw`
        SELECT "id" FROM "TalentProfile" WHERE "id" = ${talent.profileId}
        FOR NO KEY UPDATE`,
    );

    expect(otherResult.status).toBe("fulfilled");
    expect(blockResult).toMatchObject({
      status: "fulfilled",
      value: { status: 200, body: { withdrawnApplications: 1 } },
    });
    expect(runs).toHaveBeenCalledTimes(2);
    const profile = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: talent.profileId },
    });
    expect(profile.blockedProducers).toEqual([producer.profileId]);
  });
});
