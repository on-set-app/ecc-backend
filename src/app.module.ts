import {
  type MiddlewareConsumer,
  Module,
  type NestModule,
} from "@nestjs/common";
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from "@nestjs/core";
import { EventEmitterModule } from "@nestjs/event-emitter";
import { JwtModule } from "@nestjs/jwt";
import { ScheduleModule } from "@nestjs/schedule";
import { ThrottlerModule } from "@nestjs/throttler";

import { GlobalExceptionFilter } from "./common/filters/global-exception.filter";
import { ClientIpMiddleware } from "./common/middleware/client-ip.middleware";
import { InvalidInputMiddleware } from "./common/middleware/invalid-input.middleware";
import {
  ApiThrottlerGuard,
  IpBurstThrottlerGuard,
  apiThrottlerOptions,
} from "./common/guards/api-throttler.guard";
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
// UX phase B5: stored tick boxes (the owner's read).
import { ConsentModule } from "./modules/consent/consent.module";
// UX phase B4: plans (FREE / PRO), no payment.
import { PlanModule } from "./modules/plan/plan.module";
import { CronModule } from "./modules/cron/cron.module";
// UX phase B7: the GUARDIAN_MINORS switch and GET /v1/public/features.
import { GuardianModule } from "./modules/guardian/guardian.module";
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
import { ReferralModule } from "./modules/referral/referral.module";
import { ReportModule } from "./modules/report/report.module";
import { ProjectModule } from "./modules/project/project.module";
// UX phase B6: project team (members, invites).
import { ProjectTeamModule } from "./modules/project-team/project-team.module";
import { ProjectTypeTaxonomyModule } from "./modules/project-type-taxonomy/project-type-taxonomy.module";
import { PublicModule } from "./modules/public/public.module";
import { SavedSearchModule } from "./modules/saved-search/saved-search.module";
import { SkillTaxonomyModule } from "./modules/skill-taxonomy/skill-taxonomy.module";
import { SupportModule } from "./modules/support/support.module";
import { TabBadgesModule } from "./modules/tab-badges/tab-badges.module";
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
    // Coarse per-instance abuse control. Credential/OTP limits also have
    // durable Postgres counters; this is not a distributed quota/billing meter.
    ThrottlerModule.forRootAsync({ useFactory: apiThrottlerOptions }),
    R2Module,
    AuthModule,
    AdminModule,
    TalentModule,
    ProducerModule,
    PublicModule,
    // Talent referral program (docs/referral/CONTRACT.md).
    ReferralModule,
    // Round 3: the admin-managed skills taxonomy and its public read.
    SkillTaxonomyModule,
    // Round 4 set 3: the admin-managed project types' public read.
    ProjectTypeTaxonomyModule,
    MediaModule,
    VerificationModule,
    ProjectModule,
    // UX phase B6: project team (members, invites).
    ProjectTeamModule,
    ApplicationModule,
    BookingModule,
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
    ReportModule,
    NotificationModule,
    ModerationModule,
    UsersModule,
    // UX phase B5: GET /v1/me/consents.
    ConsentModule,
    // UX phase B4: GET and PUT /v1/me/plan.
    PlanModule,
    // UX phase B7: guardian-managed minors (global switch).
    GuardianModule,
    // UX phase B8: POST /v1/support and /v1/admin/support-requests.
    SupportModule,
    // Update 5: GET /v1/me/badges and POST /v1/me/badges/seen.
    TabBadgesModule,
    HealthModule,
    CronModule,
  ],
  providers: [
    { provide: APP_INTERCEPTOR, useClass: RequestIdInterceptor },
    SentryShutdownHook,
    { provide: APP_FILTER, useClass: GlobalExceptionFilter },
    { provide: APP_GUARD, useClass: IpBurstThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: ApiThrottlerGuard },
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
