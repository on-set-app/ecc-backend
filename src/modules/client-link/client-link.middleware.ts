import {
  Injectable,
  type INestApplication,
  type NestMiddleware,
} from "@nestjs/common";
import {
  InjectThrottlerStorage,
  type ThrottlerStorage,
} from "@nestjs/throttler";
import type { NextFunction, Request, Response } from "express";

import { AppConfigService } from "../../config/config.service";

import {
  CLIENT_LINK_IP_BUCKET,
  CLIENT_LINK_IP_LIMIT,
  CLIENT_LINK_IP_TTL_MS,
  CLIENT_LINK_MAX_BODY_BYTES,
  CLIENT_LINK_PUBLIC_PATH,
} from "./client-link.constants";
import { sendClientLinkError } from "./client-link.error-response";
import {
  applyBaselineHeaders,
  CLIENT_LINK_REQ_LINK_ID,
  tokenFromUrl,
} from "./client-link.http";
import { ClientLinkSigner } from "./client-link.signer";

const HTTP_LENGTH_REQUIRED = 411;
const HTTP_TOO_LARGE = 413;
const HTTP_TOO_MANY = 429;
const BODY_METHODS: ReadonlySet<string> = new Set(["POST", "PUT", "PATCH"]);

// =============================================================================
// /p request plumbing (ON-SET 2, R-19).
// =============================================================================

/**
 * The /p body cap, enforced BEFORE any body parser reads a byte. It must be
 * registered ahead of the app-wide parsers (registerClientLinkRequestLimits,
 * from main.ts and the test app): a body with a declared length over
 * CLIENT_LINK_MAX_BODY_BYTES is refused unread, and a body without a declared
 * length (chunked) is refused outright, since browsers always send one. The
 * parser then reads at most the declared length. Refusals render through the
 * page / `{ code }` path, never the API envelope.
 */
export function clientLinkRequestLimit(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (BODY_METHODS.has(req.method)) {
    const declared = req.headers["content-length"];
    if (declared === undefined) {
      if (req.headers["transfer-encoding"]) {
        sendClientLinkError(req, res, HTTP_LENGTH_REQUIRED);
        return;
      }
    } else {
      const length = Number(declared);
      if (!Number.isFinite(length) || length > CLIENT_LINK_MAX_BODY_BYTES) {
        sendClientLinkError(req, res, HTTP_TOO_LARGE);
        return;
      }
    }
  }
  next();
}

/** Mount the /p body cap. Call before the app's body parsers are registered. */
export function registerClientLinkRequestLimits(app: INestApplication): void {
  app.use(`/${CLIENT_LINK_PUBLIC_PATH}`, clientLinkRequestLimit);
}

/**
 * Module middleware for every /p route, before any guard:
 *   1. the baseline security headers (so 404s, 429s and crashes carry them);
 *   2. the token's signature, verified once, for the throttle tracker
 *      (`ip:<linkId>`, or `ip:-` for anything that is not a real link);
 *   3. the looser per-IP limit across all of /p, counted in the app's
 *      throttler storage. Like every @Throttle in the app it applies in
 *      production only (ThrottlerModule's skipIf).
 */
@Injectable()
export class ClientLinkHttpMiddleware implements NestMiddleware {
  constructor(
    private readonly signer: ClientLinkSigner,
    private readonly config: AppConfigService,
    @InjectThrottlerStorage() private readonly storage: ThrottlerStorage,
  ) {}

  async use(req: Request, res: Response, next: NextFunction): Promise<void> {
    applyBaselineHeaders(res);
    const token = tokenFromUrl(req.originalUrl ?? req.url);
    (req as unknown as Record<string, unknown>)[CLIENT_LINK_REQ_LINK_ID] = token
      ? this.signer.verify(token)
      : null;

    if (this.config.isProduction()) {
      const record = await this.storage.increment(
        `${CLIENT_LINK_IP_BUCKET}:${req.ip ?? "-"}`,
        CLIENT_LINK_IP_TTL_MS,
        CLIENT_LINK_IP_LIMIT,
        CLIENT_LINK_IP_TTL_MS,
        CLIENT_LINK_IP_BUCKET,
      );
      if (record.isBlocked) {
        // The storage reports seconds.
        res.setHeader(
          "Retry-After",
          String(Math.max(1, record.timeToBlockExpire)),
        );
        sendClientLinkError(req, res, HTTP_TOO_MANY);
        return;
      }
    }
    next();
  }
}
