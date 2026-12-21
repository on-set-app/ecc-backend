import type { Prisma } from "@prisma/client";
import request from "supertest";

import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RedisService } from "../../src/infra/redis/redis.service";
import { TalentBlockRepository } from "../../src/modules/talent/block/talent-block.repository";
import {
  ENDED_SHOOT,
  TalentBlockFixtures,
  type BlockParty,
} from "../helpers/talent-block-fixtures";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// Talent profile phase (B4) — a booking completion racing a block of the same
// pair. Completion now writes the talent row (readiness: a COMPLETED booking
// is a credit), so it takes the talent row lock first, the order a block
// takes (talent row, then the pair's Application rows).
// -----------------------------------------------------------------------------
// The interleavings are forced, as in talent-block-concurrency.spec: a test
// transaction holds a row, the two requests start, and it lets go only once
// pg_stat_activity shows both queued.
//   1. Completion first: the test holds the Booking row, so completion stops
//      at its status update; the block then queues behind completion's talent
//      lock. Taking the talent lock only after the update (the order before
//      this fix) has completion hold the Application while the block holds
//      the talent row and waits for it: a deadlock, 40P01.
//   2. Block first: the test holds the Application; the block holds the
//      talent row and waits; completion queues behind it, then finds the pair
//      blocked: 403 BOOKING_CLOSED, never a 500.
// =============================================================================

const PHONE_PREFIX = "+2010778421";
const QUEUE_WAIT_MS = 5_000;
const POLL_MS = 20;
const TX_OPTIONS = { timeout: 20_000, maxWait: 5_000 };

type Res = { status: number; body: { code?: string; status?: string } };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("integration — booking completion racing a block (B4)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let blocks: TalentBlockRepository;
  let seed: TalentBlockFixtures;

  /** An ACCEPTED booking whose shoot has ended: ready to complete. */
  async function completable() {
    const talent = await seed.talent();
    const producer = await seed.producer();
    const role = await seed.project(producer.profileId, "Nile Ad", ENDED_SHOOT);
    const app = await seed.apply(role.roleId, talent.profileId, "BOOKED");
    const booking = await seed.offer(app, producer.profileId, "ACCEPTED");
    await seed.thread(
      app.id,
      talent.profileId,
      producer.profileId,
      "CONFIRMED",
    );
    return { talent, producer, app, booking };
  }

  const complete = (producer: BlockParty, bookingId: string) =>
    request(ctx.app.getHttpServer())
      .post(`/v1/bookings/${bookingId}/complete`)
      .set("Authorization", `Bearer ${producer.token}`)
      .send({})
      .then((res) => res as unknown as Res);

  const block = (talent: BlockParty, producer: BlockParty) =>
    seed
      .block(talent, { producerId: producer.profileId })
      .then((res) => res as unknown as Res);

  /** Waits until `n` other sessions are waiting on a row lock. */
  async function waitForLockWaiters(n: number): Promise<void> {
    const deadline = Date.now() + QUEUE_WAIT_MS;
    while (Date.now() < deadline) {
      const [row] = await prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid()
          AND wait_event_type = 'Lock'`;
      if (row.n >= n) return;
      await sleep(POLL_MS);
    }
    throw new Error(`fewer than ${n} sessions ever queued on a lock`);
  }

  /**
   * Takes the row lock `hold` takes, starts `first`, waits until it queues,
   * starts `second`, waits until both queue, then lets go.
   */
  async function race(
    hold: (tx: Prisma.TransactionClient) => Promise<unknown>,
    first: () => Promise<Res>,
    second: () => Promise<Res>,
  ) {
    let a!: Promise<Res>;
    let b!: Promise<Res>;
    await prisma.$transaction(async (tx) => {
      await hold(tx);
      a = first();
      await waitForLockWaiters(1);
      b = second();
      await waitForLockWaiters(2);
    }, TX_OPTIONS);
    return Promise.allSettled([a, b]);
  }

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    blocks = ctx.app.get(TalentBlockRepository);
    seed = new TalentBlockFixtures(ctx.app, PHONE_PREFIX);
  });

  afterAll(async () => {
    await seed.cleanup();
    await ctx.close();
  });

  beforeEach(async () => {
    await ctx.app.get(RedisService).getClient().flushdb();
    await seed.cleanup();
  });

  afterEach(() => jest.restoreAllMocks());

  it("completion first: both finish, first time, with no deadlock", async () => {
    const { talent, producer, booking } = await completable();
    const runs = jest.spyOn(blocks, "block");

    const [completed, blocked] = await race(
      (tx) => tx.$queryRaw`
        SELECT "id" FROM "Booking" WHERE "id" = ${booking.id} FOR UPDATE`,
      () => complete(producer, booking.id),
      () => block(talent, producer),
    );

    expect(completed).toMatchObject({
      status: "fulfilled",
      value: { status: 200, body: { status: "COMPLETED" } },
    });
    expect(blocked).toMatchObject({
      status: "fulfilled",
      value: { status: 200 },
    });
    // The block never lost a deadlock (it would have run twice).
    expect(runs).toHaveBeenCalledTimes(1);
    const profile = await prisma.talentProfile.findUniqueOrThrow({
      where: { id: talent.profileId },
      select: { blockedProducers: true },
    });
    expect(profile.blockedProducers).toEqual([producer.profileId]);
  });

  it("block first: completion answers 403 BOOKING_CLOSED, never a 500", async () => {
    const { talent, producer, app, booking } = await completable();
    const runs = jest.spyOn(blocks, "block");

    const [blocked, completed] = await race(
      (tx) => tx.$queryRaw`
        SELECT "status" FROM "Application" WHERE "id" = ${app.id} FOR UPDATE`,
      () => block(talent, producer),
      () => complete(producer, booking.id),
    );

    expect(blocked).toMatchObject({
      status: "fulfilled",
      value: { status: 200 },
    });
    expect(completed).toMatchObject({
      status: "fulfilled",
      value: { status: 403, body: { code: "BOOKING_CLOSED" } },
    });
    expect(runs).toHaveBeenCalledTimes(1);
    const row = await prisma.booking.findUniqueOrThrow({
      where: { id: booking.id },
      select: { status: true },
    });
    expect(row.status).toBe("ACCEPTED");
  });
});
