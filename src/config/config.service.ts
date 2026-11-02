import { Injectable } from "@nestjs/common";

import { CRON_MODES } from "../infra/cron/cron.constants";

import {
  type AppConfig,
  type BuildConfig,
  type CronConfig,
  parseEnv,
  type ProxyConfig,
  r2EndpointFor,
} from "./env.schema";

type MediaConfig = AppConfig["media"] & { readonly endpoint: string };
type SmsConfig = AppConfig["sms"] & { readonly phoneOtpEnabled: boolean };

@Injectable()
export class AppConfigService {
  private constructor(private readonly config: AppConfig) {}

  static fromProcessEnv(
    raw: NodeJS.ProcessEnv = process.env,
  ): AppConfigService {
    return new AppConfigService(parseEnv(raw));
  }

  static fromValues(config: AppConfig): AppConfigService {
    return new AppConfigService(config);
  }

  get env(): AppConfig["env"] {
    return this.config.env;
  }

  get port(): number {
    return this.config.port;
  }

  get logLevel(): AppConfig["logLevel"] {
    return this.config.logLevel;
  }

  get corsOrigins(): readonly string[] {
    return this.config.corsOrigins;
  }

  get sentryDsn(): string | undefined {
    return this.config.sentryDsn;
  }

  get db(): AppConfig["db"] {
    return this.config.db;
  }

  get redis(): AppConfig["redis"] {
    return this.config.redis;
  }

  get cron(): CronConfig {
    return (
      this.config.cron ?? {
        mode: CRON_MODES.IN_PROCESS,
        oidcAudience: undefined,
        invokerEmail: undefined,
      }
    );
  }

  get proxy(): ProxyConfig {
    return this.config.proxy ?? { sharedSecret: undefined };
  }

  get build(): BuildConfig {
    return this.config.build ?? { gitSha: undefined };
  }

  get auth(): AppConfig["auth"] {
    return this.config.auth;
  }

  get sms(): SmsConfig {
    const sms = this.config.sms;
    return { ...sms, phoneOtpEnabled: sms.phoneOtpEnabled ?? false };
  }

  get media(): MediaConfig {
    const media = this.config.media;
    return {
      ...media,
      endpoint: media.endpoint ?? r2EndpointFor(media.accountId),
    };
  }

  get otp(): AppConfig["otp"] {
    return this.config.otp;
  }

  get plans(): AppConfig["plans"] {
    return this.config.plans;
  }

  get rateLimits(): AppConfig["rateLimits"] {
    return this.config.rateLimits;
  }

  get support(): AppConfig["support"] {
    return this.config.support;
  }

  isProduction(): boolean {
    return this.config.env === "production";
  }

  isTest(): boolean {
    return this.config.env === "test";
  }
}
