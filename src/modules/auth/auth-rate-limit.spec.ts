import type { PrismaService } from "../../infra/prisma/prisma.service";
import { LOCKOUT_WINDOW_SECONDS } from "../admin/auth/admin-auth.service";

import {
  AUTH_RATE_LIMIT_LONGEST_WINDOW_SECONDS,
  AUTH_RATE_LIMIT_SWEEP_GRACE_SECONDS,
  deleteStaleAuthRateLimits,
} from "./auth-rate-limit";
import { RATE_LIMIT_WINDOW_SECONDS } from "./otp/otp.constants";

describe("deleteStaleAuthRateLimits", () => {
  const NOW = new Date("2026-12-12T12:00:00.000Z");

  function prismaWith(count: number) {
    const deleteMany = jest.fn().mockResolvedValue({ count });
    const prisma = {
      authRateLimit: { deleteMany },
    } as unknown as PrismaService;
    return { prisma, deleteMany };
  }

  it("deletes the rows whose one-hour window ended more than an hour ago", async () => {
    const { prisma, deleteMany } = prismaWith(7);

    await expect(deleteStaleAuthRateLimits(prisma, NOW)).resolves.toBe(7);

    expect(deleteMany).toHaveBeenCalledTimes(1);
    expect(deleteMany).toHaveBeenCalledWith({
      // windowStart + 1 h (window) + 1 h (grace) < now
      where: { windowStart: { lt: new Date("2026-12-12T10:00:00.000Z") } },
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
  });
});
