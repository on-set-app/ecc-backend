import { Injectable, Logger } from '@nestjs/common';
import { PutObjectCommand, DeleteObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AppConfigService } from '../../config/config.service';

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
const DEV_STUB_ACCOUNT_ID = 'dev-placeholder';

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
        region: 'auto',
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
        headers: { 'Content-Type': params.contentType },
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
      headers: { 'Content-Type': params.contentType },
    };
  }

  async deleteObject(key: string): Promise<void> {
    if (this.devStub) {
      // Mirror MediaDevStubController's filename rule.
      const filePath = join(
        tmpdir(),
        'ecc-dev-uploads',
        key.replace(/[^a-zA-Z0-9._-]+/g, '_'),
      );
      await unlink(filePath).catch(() => {
        /* file may not exist; ignore */
      });
      return;
    }
    await this.client!.send(
      new DeleteObjectCommand({ Bucket: this.config.media.bucket, Key: key }),
    );
  }

  publicUrlFor(key: string): string {
    const base = this.config.media.publicBaseUrl.replace(/\/+$/, '');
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
