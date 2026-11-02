import { createHash, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

import { Injectable, type NestMiddleware } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";

import { AppConfigService } from "../../config/config.service";

// =============================================================================
// ClientIpMiddleware — the caller's real address behind the Cloudflare Worker.
// -----------------------------------------------------------------------------
// Public traffic reaches Cloud Run through a Cloudflare Worker, so the socket
// address (and the X-Forwarded-For hop Google's front end appends) is a
// Cloudflare one. The Worker sends the caller's address in x-onset-client-ip
// and proves itself with x-onset-proxy-secret = PROXY_SHARED_SECRET.
//
// Only when that secret matches (constant-time) is the header trusted; it then
// shadows `req.ip`, so everything that reads `req.ip` (the throttler's tracker,
// @Ip(), audit rows) sees the client. Otherwise `req.ip` stays what Express
// derives with `trust proxy 1`: right for direct run.app calls.
// Header names are the contract with infra/workers/api-proxy/index.js.
// =============================================================================

export const CLIENT_IP_HEADER = "x-onset-client-ip";
export const PROXY_SECRET_HEADER = "x-onset-proxy-secret";

@Injectable()
export class ClientIpMiddleware implements NestMiddleware {
  private readonly secretDigest: Buffer | null;

  constructor(config: AppConfigService) {
    const secret = config.proxy.sharedSecret;
    this.secretDigest = secret ? digest(secret) : null;
  }

  use(req: Request, _res: Response, next: NextFunction): void {
    const clientIp = this.trustedClientIp(req);
    if (clientIp) {
      Object.defineProperty(req, "ip", {
        value: clientIp,
        configurable: true,
        enumerable: true,
      });
    }
    next();
  }

  private trustedClientIp(req: Request): string | null {
    if (!this.secretDigest) return null;
    const presented = single(req.headers[PROXY_SECRET_HEADER]);
    if (!presented) return null;
    // Digests have equal length, so timingSafeEqual never throws on length.
    if (!timingSafeEqual(digest(presented), this.secretDigest)) return null;
    const ip = single(req.headers[CLIENT_IP_HEADER])?.trim();
    return ip && isIP(ip) !== 0 ? ip : null;
  }
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function single(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
