import { CRON_JOB_NAMES } from "../../src/infra/cron/cron.constants";
import { PrismaService } from "../../src/infra/prisma/prisma.service";
import { RATE_LIMIT_SCOPES } from "../../src/modules/auth/otp/otp.constants";
import { CronDispatcher } from "../../src/modules/cron/cron-dispatcher.service";
import { createTestApp, type TestApp } from "../helpers/test-app";

// =============================================================================
// The hourly AuthRateLimit sweep (round 4 set 2), through the dispatcher Cloud
// Scheduler calls, on the real advisory lock and a real Postgres.
// -----------------------------------------------------------------------------
// A row goes once the longest window any scope uses (one hour) ended more than
// an hour ago, i.e. windowStart is over two hours old. Everything younger
// stays, whatever its scope, including an admin lockout row whose 15-minute
// window has lapsed (harmless: a lapsed row reads as no row).
// =============================================================================

const MINUTE = 60_000;
const SUBJECT = `sweep-${process.pid}`;

describe("integration — AuthRateLimit sweep (round 4 set 2)", () => {
  let ctx: TestApp;
  let prisma: PrismaService;
  let dispatcher: CronDispatcher;

  const mine = { key: { contains: SUBJECT } };

  beforeAll(async () => {
    ctx = await createTestApp();
    prisma = ctx.app.get(PrismaService);
    dispatcher = ctx.app.get(CronDispatcher);
  });

  afterAll(async () => {
    await prisma.authRateLimit.deleteMany({ where: mine });
    await ctx.close();
  });

  beforeEach(async () => {
    await prisma.authRateLimit.deleteMany({ where: mine });
  });

  async function row(key: string, ageMs: number, count = 3): Promise<string> {
    const full = `${key}${SUBJECT}`;
    await prisma.authRateLimit.create({
      data: { key: full, count, windowStart: new Date(Date.now() - ageMs) },
    });
    return full;
  }

  async function keysLeft(): Promise<string[]> {
    const rows = await prisma.authRateLimit.findMany({
      where: mine,
      select: { key: true },
    });
    return rows.map((r) => r.key).sort();
  }

  it("deletes rows whose window ended more than an hour ago, in every scope, and keeps the rest", async () => {
    const stale = [
      await row(`${RATE_LIMIT_SCOPES.EMAIL}:a-`, 121 * MINUTE),
      await row(`${RATE_LIMIT_SCOPES.IP}:b-`, 5 * 60 * MINUTE),
      await row(`${RATE_LIMIT_SCOPES.STATUS_EMAIL}:c-`, 24 * 60 * MINUTE),
      await row(`${RATE_LIMIT_SCOPES.STATUS_IP}:d-`, 3 * 60 * MINUTE),
      await row("admin:login:fail:e-", 121 * MINUTE),
    ];
    const kept = [
      // Window ended 59 minutes ago: not yet.
      await row(`${RATE_LIMIT_SCOPES.EMAIL}:f-`, 119 * MINUTE),
      // A live window, at its limit.
      await row(`${RATE_LIMIT_SCOPES.STATUS_EMAIL}:g-`, 10 * MINUTE, 10),
      await row(`${RATE_LIMIT_SCOPES.STATUS_IP}:h-`, 59 * MINUTE, 30),
      // A live admin lockout, and a lapsed one younger than the cut-off.
      await row("admin:login:fail:i-", 5 * MINUTE, 10),
      await row("admin:login:fail:j-", 30 * MINUTE, 10),
    ];

    const result = await dispatcher.run(CRON_JOB_NAMES.AUTH_RATE_LIMIT_SWEEP);

    expect(result).toEqual({ job: "auth-rate-limit-sweep", ran: true });
    expect(await keysLeft()).toEqual([...kept].sort());
    expect(
      await prisma.authRateLimit.count({ where: { key: { in: stale } } }),
    ).toBe(0);
  });

  it("UX phase B1: keeps the 24-hour scopes until their window ended an hour ago", async () => {
    const stale = [
      await row(`${RATE_LIMIT_SCOPES.CODE_GUESS_DAY}:m-`, 26 * 60 * MINUTE),
      await row(
        `${RATE_LIMIT_SCOPES.VERIFY_SEND_USER_DAY}:n-`,
        26 * 60 * MINUTE,
      ),
      // The hourly half of the code-guess budget goes after the hour.
      await row(`${RATE_LIMIT_SCOPES.CODE_GUESS_HOUR}:o-`, 121 * MINUTE),
    ];
    const kept = [
      await row(`${RATE_LIMIT_SCOPES.CODE_GUESS_DAY}:p-`, 3 * 60 * MINUTE, 20),
      await row(
        `${RATE_LIMIT_SCOPES.VERIFY_SEND_USER_DAY}:q-`,
        24 * 60 * MINUTE,
        10,
      ),
      await row(`${RATE_LIMIT_SCOPES.CODE_GUESS_HOUR}:r-`, 30 * MINUTE, 10),
    ];

    await dispatcher.run(CRON_JOB_NAMES.AUTH_RATE_LIMIT_SWEEP);

    expect(await keysLeft()).toEqual([...kept].sort());
    expect(
      await prisma.authRateLimit.count({ where: { key: { in: stale } } }),
    ).toBe(0);
  });

  it("leaves live counts untouched and is safe to run again", async () => {
    const live = await row(`${RATE_LIMIT_SCOPES.IP}:k-`, 30 * MINUTE, 17);
    await row(`${RATE_LIMIT_SCOPES.IP}:l-`, 150 * MINUTE);

    await dispatcher.run(CRON_JOB_NAMES.AUTH_RATE_LIMIT_SWEEP);
    await dispatcher.run(CRON_JOB_NAMES.AUTH_RATE_LIMIT_SWEEP);

    expect(await keysLeft()).toEqual([live]);
    const { count } = await prisma.authRateLimit.findUniqueOrThrow({
      where: { key: live },
    });
    expect(count).toBe(17);
  });
});
