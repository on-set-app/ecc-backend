import type { PrismaService } from "../../infra/prisma/prisma.service";
import { LOCKOUT_WINDOW_SECONDS } from "../admin/auth/admin-auth.service";

import {
  AUTH_RATE_LIMIT_DAY_WINDOW_SECONDS,
  AUTH_RATE_LIMIT_LONGEST_WINDOW_SECONDS,
  AUTH_RATE_LIMIT_SWEEP_GRACE_SECONDS,
  DAY_WINDOW_SCOPES,
  deleteStaleAuthRateLimits,
  peekAuthRateLimit,
} from "./auth-rate-limit";
import {
  RATE_LIMIT_SCOPES,
  RATE_LIMIT_WINDOW_SECONDS,
} from "./otp/otp.constants";

describe("deleteStaleAuthRateLimits", () => {
  const NOW = new Date("2026-12-12T12:00:00.000Z");

  function prismaWith(count: number) {
    const deleteMany = jest.fn().mockResolvedValue({ count });
    const prisma = {
      authRateLimit: { deleteMany },
    } as unknown as PrismaService;
    return { prisma, deleteMany };
  }

  it("deletes the rows whose window ended more than an hour ago (24 h for the day scopes)", async () => {
    const { prisma, deleteMany } = prismaWith(7);

    await expect(deleteStaleAuthRateLimits(prisma, NOW)).resolves.toBe(7);

    expect(deleteMany).toHaveBeenCalledTimes(1);
    expect(deleteMany).toHaveBeenCalledWith({
      where: {
        OR: [
          // windowStart + 1 h (window) + 1 h (grace) < now
          {
            windowStart: { lt: new Date("2026-12-12T10:00:00.000Z") },
            NOT: {
              OR: [
                { key: { startsWith: "code-guess:email-day:" } },
                { key: { startsWith: "email-verify-send:user-day:" } },
              ],
            },
          },
          // UX phase B1: windowStart + 24 h (window) + 1 h (grace) < now
          { windowStart: { lt: new Date("2026-12-11T11:00:00.000Z") } },
        ],
      },
    });
  });

  it("covers every scope's window: no live row is ever old enough to go", () => {
    // The otp:* and email-status:* request window, and the admin lockout.
    for (const window of [RATE_LIMIT_WINDOW_SECONDS, LOCKOUT_WINDOW_SECONDS]) {
      expect(window).toBeLessThanOrEqual(
        AUTH_RATE_LIMIT_LONGEST_WINDOW_SECONDS,
      );
    }
    expect(AUTH_RATE_LIMIT_SWEEP_GRACE_SECONDS).toBe(3600);
    // UX phase B1: the day-window scopes are swept on their own cutoff.
    expect(AUTH_RATE_LIMIT_DAY_WINDOW_SECONDS).toBe(86_400);
    expect(DAY_WINDOW_SCOPES).toEqual([
      RATE_LIMIT_SCOPES.CODE_GUESS_DAY,
      RATE_LIMIT_SCOPES.VERIFY_SEND_USER_DAY,
    ]);
  });
});

describe("peekAuthRateLimit", () => {
  const NOW = new Date("2026-12-16T12:00:00.000Z");
  const prismaWith = (row: { count: number; windowStart: Date } | null) =>
    ({
      authRateLimit: { findUnique: jest.fn().mockResolvedValue(row) },
    }) as unknown as PrismaService;
  const peek = (row: { count: number; windowStart: Date } | null) =>
    peekAuthRateLimit(prismaWith(row), "k", 10, NOW, "Too many");

  it("lets a request through with no row or a count under the limit", async () => {
    await expect(peek(null)).resolves.toBeUndefined();
    await expect(
      peek({ count: 9, windowStart: new Date("2026-12-16T11:30:00.000Z") }),
    ).resolves.toBeUndefined();
  });

  it("ignores a lapsed window", async () => {
    await expect(
      peek({ count: 50, windowStart: new Date("2026-12-16T10:59:00.000Z") }),
    ).resolves.toBeUndefined();
  });

  it("refuses at the limit with the shared 429 and retryAfterSeconds", async () => {
    await expect(
      peek({ count: 10, windowStart: new Date("2026-12-16T11:30:00.000Z") }),
    ).rejects.toMatchObject({
      code: "OTP_TOO_MANY_ATTEMPTS",
      status: 429,
      params: { retryAfterSeconds: 1800 },
    });
  });
});
