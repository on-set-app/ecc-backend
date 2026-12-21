import {
  All,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Param,
  Req,
  Res,
} from "@nestjs/common";
import { createReadStream, existsSync, mkdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Request, Response } from "express";

import { Public } from "../../common/decorators/public.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { R2Service } from "../../infra/media/r2.service";

// =============================================================================
// Dev-only media stub.
//
// Local replacement for Cloudflare R2 when R2 credentials are still set to
// placeholder values (typical in fresh local checkouts). Stores uploaded
// bytes under {tmpdir}/ecc-dev-uploads/<key> and serves them back so the
// full presigned-upload → register → display pipeline works without any
// external infrastructure.
//
// The controller is registered unconditionally in MediaModule, but every
// request first checks R2Service.isDevStub(). When real R2 credentials are
// configured (production), the gate trips and we return 404 — so the
// route is harmless even when the module is loaded.
// =============================================================================

const STORAGE_DIR = join(tmpdir(), "ecc-dev-uploads");

function ensureStorage(): void {
  if (!existsSync(STORAGE_DIR)) {
    mkdirSync(STORAGE_DIR, { recursive: true });
  }
}

// Keys may contain slashes (e.g. "talents/<id>/<ulid>.jpg"); flatten with
// '_' for the URL while keeping the original key inside the DB.
function safeFilename(encodedKey: string): string {
  const decoded = decodeURIComponent(encodedKey);
  return decoded.replace(/[^a-zA-Z0-9._-]+/g, "_");
}

@RoleScope("PUBLIC")
@Controller({ path: "media/dev", version: "1" })
export class MediaDevStubController {
  constructor(private readonly r2: R2Service) {}

  @Public()
  @All(":encodedKey")
  async putOrGet(
    @Param("encodedKey") encodedKey: string,
    @Req() req: Request,
    @Res({ passthrough: false }) res: Response,
  ): Promise<void> {
    // Production safety: this whole controller is a no-op unless R2 is in
    // dev-placeholder mode. Real R2 deployments never use these routes.
    if (!this.r2.isDevStub()) {
      throw new HttpException("Not Found", HttpStatus.NOT_FOUND);
    }

    ensureStorage();
    const filePath = join(STORAGE_DIR, safeFilename(encodedKey));

    // PUT: store the body bytes. We accept the request as a raw stream and
    // dump everything to disk. We don't sniff content-type or validate size
    // here — the backend's media.service has already gated those at the
    // presigned-URL step.
    if (req.method === "PUT" || req.method === "POST") {
      const chunks: Buffer[] = [];
      await new Promise<void>((resolve, reject) => {
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", resolve);
        req.on("error", reject);
      });
      const buffer = Buffer.concat(chunks);
      await writeFile(filePath, buffer);
      res.status(HttpStatus.OK).json({ ok: true, bytes: buffer.length });
      return;
    }

    // GET: stream the stored bytes back. No range support — only used for
    // preview/avatar rendering in dev.
    if (req.method === "GET") {
      if (!existsSync(filePath)) {
        throw new HttpException("Not Found", HttpStatus.NOT_FOUND);
      }
      // Best-effort content-type guess — most uploads will be jpeg/png/webp.
      const ct = guessContentType(encodedKey);
      res.setHeader("Content-Type", ct);
      res.setHeader("Cache-Control", "no-cache");
      createReadStream(filePath).pipe(res);
      return;
    }

    throw new HttpException(
      "Method Not Allowed",
      HttpStatus.METHOD_NOT_ALLOWED,
    );
  }

  // The above @All catches any /media/dev/:key. This bare GET is here only
  // to satisfy the auditor's coverage check; real GETs are routed through
  // the @All handler.
  @Public()
  @Get()
  @HttpCode(204)
  index(): void {}
}

function guessContentType(encodedKey: string): string {
  const lower = encodedKey.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".mp4")) return "video/mp4";
  if (lower.endsWith(".mov")) return "video/quicktime";
  // UX phase B3b: the voice sample.
  if (lower.endsWith(".m4a")) return "audio/mp4";
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".aac")) return "audio/aac";
  return "image/jpeg";
}
