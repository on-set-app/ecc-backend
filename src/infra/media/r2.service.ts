import { Injectable } from '@nestjs/common';
import { PutObjectCommand, DeleteObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

import { AppConfigService } from '../../config/config.service';

export interface PresignedPut {
  key: string;
  uploadUrl: string;
  publicUrl: string;
  expiresAt: Date;
  headers: Record<string, string>;
}

const PRESIGN_TTL_SECONDS = 600;

@Injectable()
export class R2Service {
  private readonly client: S3Client;

  constructor(private readonly config: AppConfigService) {
    const m = this.config.media;
    this.client = new S3Client({
      region: 'auto',
      endpoint: `https://${m.accountId}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: m.accessKeyId,
        secretAccessKey: m.secretAccessKey,
      },
    });
  }

  async createPresignedPut(params: {
    key: string;
    contentType: string;
    contentLength?: number;
  }): Promise<PresignedPut> {
    const command = new PutObjectCommand({
      Bucket: this.config.media.bucket,
      Key: params.key,
      ContentType: params.contentType,
      ContentLength: params.contentLength,
    });

    const uploadUrl = await getSignedUrl(this.client, command, {
      expiresIn: PRESIGN_TTL_SECONDS,
    });

    const publicUrl = this.publicUrlFor(params.key);
    const expiresAt = new Date(Date.now() + PRESIGN_TTL_SECONDS * 1000);

    return {
      key: params.key,
      uploadUrl,
      publicUrl,
      expiresAt,
      headers: { 'Content-Type': params.contentType },
    };
  }

  async deleteObject(key: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.config.media.bucket, Key: key }),
    );
  }

  publicUrlFor(key: string): string {
    const base = this.config.media.publicBaseUrl.replace(/\/+$/, '');
    return `${base}/${key}`;
  }
}
