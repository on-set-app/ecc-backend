import "reflect-metadata";

import { VersioningType } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import helmet from "helmet";
import { Logger } from "nestjs-pino";

import { AppModule } from "./app.module";
import { auditRoleScopes } from "./common/bootstrap/role-scope-audit";
import { AppConfigService } from "./config/config.service";
import { parseEnv } from "./config/env.schema";
import { registerClientLinkRequestLimits } from "./modules/client-link/client-link.middleware";
import { initSentry } from "./infra/observability/sentry";

async function bootstrap(): Promise<void> {
  const bootConfig = parseEnv(process.env);
  initSentry({ env: bootConfig.env, sentryDsn: bootConfig.sentryDsn });

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    rawBody: true,
  });

  app.useLogger(app.get(Logger));

  // Cloud Run: Google's front end appends the caller to X-Forwarded-For, so
  // one trusted hop gives direct run.app callers their real address. Traffic
  // through the Cloudflare Worker gets it from ClientIpMiddleware instead
  // (x-onset-client-ip, trusted only with PROXY_SHARED_SECRET).
  app.set("trust proxy", 1);

  const config = app.get(AppConfigService);

  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginResourcePolicy: { policy: "same-site" },
    }),
  );

  app.enableCors({
    origin: config.corsOrigins.length ? [...config.corsOrigins] : false,
    credentials: true,
    methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    exposedHeaders: [
      "x-request-id",
      "Retry-After",
      "X-RateLimit-Limit",
      "X-RateLimit-Remaining",
      "X-RateLimit-Reset",
    ],
  });

  app.setGlobalPrefix("", { exclude: [] });
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: "1" });

  // ON-SET 2 (R-19): the public /p page takes small bodies only. Mounted
  // BEFORE the app-wide parsers so an oversized body is refused unread.
  registerClientLinkRequestLimits(app);
  app.useBodyParser("json", { limit: "1mb" });
  app.useBodyParser("urlencoded", { limit: "1mb", extended: true });

  // SIGTERM (Cloud Run gives 10 s) closes the app; SentryShutdownHook
  // flushes Sentry on the way out.
  app.enableShutdownHooks();

  // Fail closed: a route without a scope would be refused by RoleScopeGuard
  // at runtime anyway, but a boot failure is impossible to miss.
  const auditResult = auditRoleScopes(app);
  if (auditResult.missing.length > 0) {
    throw new Error(
      `Refusing to start: ${auditResult.missing.length} endpoints missing @RoleScope`,
    );
  }

  await app.listen(config.port, "0.0.0.0");

  const logger = app.get(Logger);
  logger.log(`API listening on :${config.port} [${config.env}]`);
}

void bootstrap();
