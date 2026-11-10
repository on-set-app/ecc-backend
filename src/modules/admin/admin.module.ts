import { Module } from "@nestjs/common";

import { PrismaModule } from "../../infra/prisma/prisma.module";
import { RedisModule } from "../../infra/redis/redis.module";
import { AuthModule } from "../auth/auth.module";

import { AdminAuditController } from "./audit/admin-audit.controller";
import { AdminAuditService } from "./audit/admin-audit.service";
import { AdminAuthController } from "./auth/admin-auth.controller";
import { AdminBookingAttentionController } from "./booking-attention/admin-booking-attention.controller";
import { AdminBookingAttentionService } from "./booking-attention/admin-booking-attention.service";
import { AdminAuthService } from "./auth/admin-auth.service";
import { AdminMetricsActivityService } from "./metrics/admin-metrics-activity.service";
import { AdminMetricsController } from "./metrics/admin-metrics.controller";
import { AdminMetricsFunnelService } from "./metrics/admin-metrics-funnel.service";
import { AdminMetricsOverviewService } from "./metrics/admin-metrics-overview.service";
import { AdminMetricsQueuesService } from "./metrics/admin-metrics-queues.service";
import { AdminMetricsTeamService } from "./metrics/admin-metrics-team.service";
import { MetricsCache } from "./metrics/metrics-cache";
import { MetricsCacheListener } from "./metrics/metrics-cache.listener";
import { AdminUsersController } from "./users/admin-users.controller";
import { AdminUsersService } from "./users/admin-users.service";

/**
 * Back-office surface: everything the admin web app calls lives under
 * /v1/admin/**. The three moderation queues (projects, verifications,
 * reports) predate this module and stay in their feature modules; new admin
 * capabilities land here.
 */
@Module({
  imports: [PrismaModule, RedisModule, AuthModule],
  controllers: [
    AdminAuthController,
    AdminUsersController,
    AdminAuditController,
    AdminBookingAttentionController,
    AdminMetricsController,
  ],
  providers: [
    AdminAuthService,
    AdminUsersService,
    AdminAuditService,
    AdminBookingAttentionService,
    AdminMetricsQueuesService,
    AdminMetricsActivityService,
    AdminMetricsOverviewService,
    AdminMetricsFunnelService,
    AdminMetricsTeamService,
    MetricsCache,
    MetricsCacheListener,
  ],
})
export class AdminModule {}
