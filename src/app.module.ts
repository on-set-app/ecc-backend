import {
  type MiddlewareConsumer,
  Module,
  type NestModule,
} from "@nestjs/common";
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { EventEmitterModule } from "@nestjs/event-emitter";
import { JwtModule } from "@nestjs/jwt";
import { ScheduleModule } from "@nestjs/schedule";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";

import { GlobalExceptionFilter } from "./common/filters/global-exception.filter";
import { ClientIpMiddleware } from "./common/middleware/client-ip.middleware";
import { InvalidInputMiddleware } from "./common/middleware/invalid-input.middleware";
import { JwtAuthGuard } from "./common/guards/jwt-auth.guard";
import { RoleScopeGuard } from "./common/guards/role-scope.guard";
import { SuspensionGuard } from "./common/guards/suspension.guard";
import { RolesGuard } from "./common/guards/roles.guard";
import { RequestIdInterceptor } from "./common/interceptors/request-id.interceptor";
import { AppConfigModule } from "./config/config.module";
import { AuditModule } from "./infra/audit/audit.module";
import { CacheModule } from "./infra/cache/cache.module";
import { SentryShutdownHook } from "./infra/observability/sentry-shutdown.hook";
import { CRON_MODES, resolveCronMode } from "./infra/cron/cron.constants";
import { CronLockModule } from "./infra/cron/cron-lock.module";
import { AppLoggerModule } from "./infra/logger/logger.module";
import { PrincipalModule } from "./infra/principal/principal.module";
import { PrismaModule } from "./infra/prisma/prisma.module";
import { RedisModule } from "./infra/redis/redis.module";
import { R2Module } from "./infra/media/r2.module";
import { AdminModule } from "./modules/admin/admin.module";
import { ApplicationModule } from "./modules/application/application.module";
import { AuthModule } from "./modules/auth/auth.module";
import { BookingModule } from "./modules/booking/booking.module";
import { ClientLinkModule } from "./modules/client-link/client-link.module";
import { CronModule } from "./modules/cron/cron.module";
import { AvailabilityModule } from "./modules/availability/availability.module";
import { HubModule } from "./modules/hub/hub.module";
import { ScheduleModule as OnsetScheduleModule } from "./modules/schedule/schedule.module";
import { DiscoveryModule } from "./modules/discovery/discovery.module";
import { HealthModule } from "./modules/health/health.module";
import { MediaModule } from "./modules/media/media.module";
import { MessagingModule } from "./modules/messaging/messaging.module";
import { ModerationModule } from "./modules/moderation/moderation.module";
import { NotificationModule } from "./modules/notification/notification.module";
import { ProducerModule } from "./modules/producer/producer.module";
import { PushModule } from "./modules/push/push.module";
import { InvitationModule } from "./modules/invitation/invitation.module";
import { RatingModule } from "./modules/rating/rating.module";
import { TapeModule } from "./modules/tape/tape.module";
import { ReportModule } from "./modules/report/report.module";
import { ProjectModule } from "./modules/project/project.module";
import { PublicModule } from "./modules/public/public.module";
import { SavedSearchModule } from "./modules/saved-search/saved-search.module";
import { TalentModule } from "./modules/talent/talent.module";
import { UsersModule } from "./modules/users/users.module";
import { VerificationModule } from "./modules/verification/verification.module";

@Module({
  imports: [
    AppConfigModule,
    AppLoggerModule,
    PrismaModule,
    AuditModule,
    // Lazy: connects only if auth uses it, and only when REDIS_URL is set.
    RedisModule,
    CacheModule,
    PrincipalModule,
    CronLockModule,
    EventEmitterModule.forRoot({ wildcard: true, delimiter: "." }),
    // The @Cron timers fire only in CRON_MODE=in-process (local development).
    // On Cloud Run (CRON_MODE=http, the production default) CPU exists only
    // during a request, so Cloud Scheduler calls /v1/internal/cron/:name
    // instead, and a warm instance must not also fire the old timers.
    ...(resolveCronMode(process.env) === CRON_MODES.IN_PROCESS
      ? [ScheduleModule.forRoot()]
      : []),
    JwtModule.register({}),
    // In-memory storage (no Redis): limits are per instance, so the real
    // ceiling is the limit × instance count (max 3). Fine for abuse control.
    ThrottlerModule.forRootAsync({
      useFactory: () => ({
        throttlers: [{ name: "default", ttl: 3600_000, limit: 60 }],
        // Local-dev escape hatch: rate limiting only matters in production.
        // Hammering OTP/applications endpoints during manual QA was pegging
        // every talent into 429s and surfacing the generic "Something went
        // wrong" toast. We still want production-side throttling intact, so
        // gate purely on NODE_ENV — `production` keeps limits, anything else
        // (development / test) skips the guard entirely. This honours both
        // the global ThrottlerGuard and per-route @Throttle() decorators.
        skipIf: () => process.env.NODE_ENV !== "production",
      }),
    }),
    R2Module,
    AuthModule,
    AdminModule,
    TalentModule,
    ProducerModule,
    PublicModule,
    MediaModule,
    VerificationModule,
    ProjectModule,
    ApplicationModule,
    BookingModule,
    AvailabilityModule,
    HubModule,
    OnsetScheduleModule,
    DiscoveryModule,
    SavedSearchModule,
    // ON-SET 2 (R-18/R-19): client links and the public /p page.
    ClientLinkModule,
    MessagingModule,
    PushModule,
    InvitationModule,
    RatingModule,
    TapeModule,
    ReportModule,
    NotificationModule,
    ModerationModule,
    UsersModule,
    HealthModule,
    CronModule,
  ],
  providers: [
    { provide: APP_INTERCEPTOR, useClass: RequestIdInterceptor },
    SentryShutdownHook,
    { provide: APP_FILTER, useClass: GlobalExceptionFilter },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_GUARD, useClass: RoleScopeGuard },
    // Admin suspension: refuses writes from suspended non-admin accounts.
    { provide: APP_GUARD, useClass: SuspensionGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    // QA 2026-11-02: NUL bytes in a path, query or body → 400, not 500.
    // ClientIpMiddleware first: everything after it (throttler, @Ip(), audit)
    // reads the caller's address from req.ip.
    consumer.apply(ClientIpMiddleware, InvalidInputMiddleware).forRoutes("*");
  }
}
