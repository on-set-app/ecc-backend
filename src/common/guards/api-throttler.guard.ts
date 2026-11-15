import { createHash } from "node:crypto";
import { Injectable, type ExecutionContext } from "@nestjs/common";
import {
  ThrottlerGuard,
  type ThrottlerLimitDetail,
  type ThrottlerModuleOptions,
  type ThrottlerRequest,
} from "@nestjs/throttler";
import type { Request, Response } from "express";

import { IS_PUBLIC_KEY } from "../decorators/public.decorator";
import { RateLimitError } from "../errors/app-error";

export const API_RATE_WINDOW_MS = 60_000;
export const API_READ_LIMIT = 120;
export const API_WRITE_LIMIT = 60;
export const IP_BURST_WINDOW_MS = 10_000;
export const IP_BURST_LIMIT = 300;

export function apiThrottlerOptions(): ThrottlerModuleOptions {
  return {
    throttlers: [
      {
        name: "default",
        ttl: API_RATE_WINDOW_MS,
        limit: (context) => {
          const req = context.switchToHttp().getRequest<Request>();
          return ["GET", "HEAD"].includes(req.method)
            ? API_READ_LIMIT
            : API_WRITE_LIMIT;
        },
      },
    ],
    // Hosted development still runs NODE_ENV=production and retains protection.
    skipIf: () => process.env.NODE_ENV !== "production",
  };
}

/** Runs AFTER JwtAuthGuard: only the verified principal can own a user bucket. */
@Injectable()
export class ApiThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(
    req: Request,
    context?: ExecutionContext,
  ): Promise<string> {
    const isPublic =
      context &&
      this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
        context.getHandler(),
        context.getClass(),
      ]);
    // Public mutations (login/OTP) remain IP-scoped even with a bearer.
    // Signed-in readers of public data still get their own account budget.
    // Explicit route trackers (e.g. public client links) still override this.
    return context &&
      (!isPublic || ["GET", "HEAD"].includes(req.method)) &&
      req.user
      ? `user:${req.user.userId}`
      : `ip:${req.ip ?? "unknown"}`;
  }

  protected async throwThrottlingException(
    context: ExecutionContext,
    detail: ThrottlerLimitDetail,
  ): Promise<void> {
    const retryAfterSeconds = Math.max(1, Math.ceil(detail.timeToBlockExpire));
    const res = context.switchToHttp().getResponse<Response>();
    res.header("Retry-After", String(retryAfterSeconds));
    res.header("Cache-Control", "no-store");
    throw new RateLimitError(
      "Too many requests",
      `Please try again in ${retryAfterSeconds} seconds.`,
      { retryAfterSeconds },
    );
  }
}

/** Cheap cross-route backstop BEFORE JWT verification, including invalid tokens. */
@Injectable()
export class IpBurstThrottlerGuard extends ApiThrottlerGuard {
  protected handleRequest(props: ThrottlerRequest): Promise<boolean> {
    return super.handleRequest({
      ...props,
      limit: IP_BURST_LIMIT,
      ttl: IP_BURST_WINDOW_MS,
      blockDuration: IP_BURST_WINDOW_MS,
      // Keep route quota headers owned by the account-aware guard.
      throttler: { ...props.throttler, name: "ip-burst", setHeaders: false },
      getTracker: (req) => `ip:${req.ip ?? "unknown"}`,
      generateKey: (_context, tracker) =>
        createHash("sha256").update(`ip-burst:v1:${tracker}`).digest("hex"),
    });
  }
}
