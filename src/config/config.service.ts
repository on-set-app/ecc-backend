import { Injectable } from "@nestjs/common";

import { CRON_MODES } from "../infra/cron/cron.constants";

import {
  type AppConfig,
  type BuildConfig,
  type ClientLinkConfig,
  type CronConfig,
  defaultClientLinkBaseUrl,
  type AccountDeletionConfig,
  type GuardianMinorsConfig,
  parseEnv,
  type ProxyConfig,
  type ReadinessConfig,
  r2EndpointFor,
  type SocialAuthConfig,
} from "./env.schema";

type MediaConfig = AppConfig["media"] & { readonly endpoint: string };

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

  get didit(): NonNullable<AppConfig["didit"]> {
    return this.config.didit ?? { environment: "disabled" };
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

  get clientLinks(): ClientLinkConfig {
    return (
      this.config.clientLinks ?? {
        baseUrl: defaultClientLinkBaseUrl(this.config.env, this.config.port),
      }
    );
  }

  get socialAuth(): SocialAuthConfig {
    return (
      this.config.socialAuth ?? {
        appleClientIds: [],
        googleClientIds: [],
        appleSignInKey: null,
      }
    );
  }

  /** B4: READINESS_MATCH_CAP; off unless set to "on". */
  get readiness(): ReadinessConfig {
    return this.config.readiness ?? { matchCap: false };
  }

  /**
   * Update 5: ACCOUNT_DELETE_REQUIRE_REAUTH and ACCOUNT_ERASURE_ENABLED;
   * each off unless set to "on".
   */
  get accountDeletion(): AccountDeletionConfig {
    return (
      this.config.accountDeletion ?? {
        requireReauth: false,
        erasureEnabled: false,
      }
    );
  }

  /** UX phase B7: GUARDIAN_MINORS; off unless set to "on". */
  get guardianMinors(): GuardianMinorsConfig {
    return this.config.guardianMinors ?? { enabled: false };
  }

  get auth(): AppConfig["auth"] {
    return this.config.auth;
  }

  get email(): AppConfig["email"] {
    return this.config.email;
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

  get emailStatus(): AppConfig["emailStatus"] {
    return this.config.emailStatus;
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
