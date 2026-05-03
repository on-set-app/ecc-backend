import { VersioningType, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { AppModule } from '../../src/app.module';
import { SMS_PORT, type SmsPort } from '../../src/modules/auth/ports/sms.port';

function normalizePhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.startsWith('20')) return `+${digits}`;
  if (digits.startsWith('0')) return `+20${digits.slice(1)}`;
  return `+20${digits}`;
}

export class CapturingSms implements SmsPort {
  private readonly codes = new Map<string, string>();

  async sendOtp(phone: string, code: string): Promise<void> {
    this.codes.set(normalizePhone(phone), code);
  }

  lastCodeFor(phone: string): string {
    const code = this.codes.get(normalizePhone(phone));
    if (!code) {
      throw new Error(`No OTP code captured for phone ${phone}`);
    }
    return code;
  }

  clear(): void {
    this.codes.clear();
  }
}

export interface TestApp {
  readonly app: INestApplication;
  readonly sms: CapturingSms;
  close(): Promise<void>;
}

export async function createTestApp(): Promise<TestApp> {
  const sms = new CapturingSms();

  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(SMS_PORT)
    .useValue(sms)
    .compile();

  const app = moduleRef.createNestApplication({ logger: false });
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  await app.init();

  return {
    app,
    sms,
    close: async () => {
      await app.close();
    },
  };
}
