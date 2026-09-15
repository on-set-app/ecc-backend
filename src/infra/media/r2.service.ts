import { Injectable, Logger } from "@nestjs/common";
import {
  PutObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { stat, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AppConfigService } from "../../config/config.service";

export interface ObjectHead {
  exists: boolean;
  contentLength: number | null;
  contentType: string | null;
}

export interface PresignedPut {
  key: string;
  uploadUrl: string;
  publicUrl: string;
  expiresAt: Date;
  headers: Record<string, string>;
}

const PRESIGN_TTL_SECONDS = 600;

// Sentinel value used in .env / .env.example to mark a placeholder R2 setup.
// When detected, R2Service skips real S3 client construction and returns
// stub URLs that route to MediaDevStubController for local dev.
const DEV_STUB_ACCOUNT_ID = "dev-placeholder";

@Injectable()
export class R2Service {
  private readonly logger = new Logger(R2Service.name);
  private readonly client: S3Client | null;
  private readonly devStub: boolean;

  constructor(private readonly config: AppConfigService) {
    const m = this.config.media;
    this.devStub = m.accountId === DEV_STUB_ACCOUNT_ID;

    if (this.devStub) {
      this.logger.warn(
        `R2 in dev-stub mode (R2_ACCOUNT_ID=${DEV_STUB_ACCOUNT_ID}). ` +
          `Uploads route to /v1/media/dev/* on this server. Do NOT use in production.`,
      );
      this.client = null;
    } else {
      this.client = new S3Client({
        region: "auto",
        endpoint: `https://${m.accountId}.r2.cloudflarestorage.com`,
        credentials: {
          accessKeyId: m.accessKeyId,
          secretAccessKey: m.secretAccessKey,
        },
      });
    }
  }

  async createPresignedPut(params: {
    key: string;
    contentType: string;
    contentLength?: number;
  }): Promise<PresignedPut> {
    const expiresAt = new Date(Date.now() + PRESIGN_TTL_SECONDS * 1000);

    if (this.devStub) {
      // Both upload and public URLs point at MediaDevStubController.
      // Same path: PUT to upload, GET to read back.
      const url = this.publicUrlFor(params.key);
      return {
        key: params.key,
        uploadUrl: url,
        publicUrl: url,
        expiresAt,
        headers: { "Content-Type": params.contentType },
      };
    }

    const command = new PutObjectCommand({
      Bucket: this.config.media.bucket,
      Key: params.key,
      ContentType: params.contentType,
      ContentLength: params.contentLength,
    });

    const uploadUrl = await getSignedUrl(this.client!, command, {
      expiresIn: PRESIGN_TTL_SECONDS,
    });

    return {
      key: params.key,
      uploadUrl,
      publicUrl: this.publicUrlFor(params.key),
      expiresAt,
      headers: { "Content-Type": params.contentType },
    };
  }

  /**
   * Short-lived read URL for a private object (ON-SET Phase 5 self-tapes).
   *
   * Unlike `publicUrlFor`, the result EXPIRES. Callers must mint one per
   * response and must never persist it — a stored signed URL decays into
   * exactly the durable-public-link problem this replaced.
   *
   * In dev-stub mode there is no signing authority, so this returns the
   * same stub URL the local MediaDevStubController serves. Local dev keeps
   * working; the access-control guarantee only exists against real R2.
   */
  async createPresignedGet(params: {
    key: string;
    ttlSeconds: number;
  }): Promise<string> {
    if (this.devStub) {
      return this.publicUrlFor(params.key);
    }
    const command = new GetObjectCommand({
      Bucket: this.config.media.bucket,
      Key: params.key,
    });
    return getSignedUrl(this.client!, command, {
      expiresIn: params.ttlSeconds,
    });
  }

  /**
   * Q1.6 (QA F-07): does the object actually exist? Registration used to
   * trust the client, so a presigned key that was never uploaded became a
   * gallery tile that 404s. In dev-stub mode the answer comes from disk.
   */
  async headObject(key: string): Promise<ObjectHead> {
    if (this.devStub) {
      try {
        const info = await stat(this.devStubPathFor(key));
        return { exists: true, contentLength: info.size, contentType: null };
      } catch {
        return { exists: false, contentLength: null, contentType: null };
      }
    }
    try {
      const head = await this.client!.send(
        new HeadObjectCommand({ Bucket: this.config.media.bucket, Key: key }),
      );
      return {
        exists: true,
        contentLength: head.ContentLength ?? null,
        contentType: head.ContentType ?? null,
      };
    } catch (err) {
      const name = (err as { name?: string }).name;
      if (name === "NotFound" || name === "NoSuchKey") {
        return { exists: false, contentLength: null, contentType: null };
      }
      throw err;
    }
  }

  /** Mirrors MediaDevStubController's filename rule. */
  private devStubPathFor(key: string): string {
    return join(
      tmpdir(),
      "ecc-dev-uploads",
      key.replace(/[^a-zA-Z0-9._-]+/g, "_"),
    );
  }

  async deleteObject(key: string): Promise<void> {
    if (this.devStub) {
      await unlink(this.devStubPathFor(key)).catch(() => {
        /* file may not exist; ignore */
      });
      return;
    }
    await this.client!.send(
      new DeleteObjectCommand({ Bucket: this.config.media.bucket, Key: key }),
    );
  }

  publicUrlFor(key: string): string {
    const base = this.config.media.publicBaseUrl.replace(/\/+$/, "");
    // Encode each path segment so keys with slashes (e.g. talents/<id>/<ulid>.jpg)
    // map to a single safe URL segment for the dev stub controller.
    if (this.devStub) {
      return `${base}/${encodeURIComponent(key)}`;
    }
    return `${base}/${key}`;
  }

  isDevStub(): boolean {
    return this.devStub;
  }
}
