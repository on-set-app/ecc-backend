import { Module } from "@nestjs/common";
import { LoggerModule as PinoLoggerModule } from "nestjs-pino";

import { AppConfigModule } from "../../config/config.module";
import { AppConfigService } from "../../config/config.service";
import { REQUEST_ID_HEADER } from "../../common/interceptors/request-id.interceptor";

import { cloudLoggingLevel } from "./cloud-logging";

@Module({
  imports: [
    PinoLoggerModule.forRootAsync({
      imports: [AppConfigModule],
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => ({
        pinoHttp: {
          level: config.logLevel,
          genReqId: (req) =>
            (req.headers[REQUEST_ID_HEADER] as string | undefined) ?? "",
          customProps: (req) => ({ requestId: (req as { id?: string }).id }),
          redact: {
            paths: [
              "req.headers.authorization",
              "req.headers.cookie",
              "req.body.password",
              "req.body.code",
              "req.body.otp",
              "req.body.phone",
              "req.body.email",
              "req.body.accessToken",
              "req.body.refreshToken",
              // Round 4: reset links, Apple/Google tokens and their nonces.
              "req.body.token",
              "req.body.identityToken",
              "req.body.idToken",
              "req.body.rawNonce",
              'res.headers["set-cookie"]',
            ],
            censor: "[REDACTED]",
          },
          // JSON lines carry a Cloud Logging `severity` (pretty dev output
          // does not need one).
          formatters:
            config.env === "development"
              ? undefined
              : { level: cloudLoggingLevel },
          // pino-pretty is a dev dependency: only the development shell gets
          // it. Staging and production ship JSON lines to the log drain.
          transport:
            config.env === "development"
              ? {
                  target: "pino-pretty",
                  options: { singleLine: true, translateTime: "SYS:standard" },
                }
              : undefined,
          serializers: {
            req: (req: { id?: string; method?: string; url?: string }) => ({
              id: req.id,
              method: req.method,
              url: req.url,
            }),
          },
        },
      }),
    }),
  ],
})
export class AppLoggerModule {}
