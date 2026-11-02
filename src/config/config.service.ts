import { Injectable } from "@nestjs/common";

import { parseEnv, type AppConfig } from "./env.schema";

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

  get auth(): AppConfig["auth"] {
    return this.config.auth;
  }

  get email(): AppConfig["email"] {
    return this.config.email;
  }

  get media(): AppConfig["media"] {
    return this.config.media;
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
