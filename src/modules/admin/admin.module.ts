import { Module } from "@nestjs/common";

import { PrismaModule } from "../../infra/prisma/prisma.module";
import { RedisModule } from "../../infra/redis/redis.module";
import { AuthModule } from "../auth/auth.module";
import { ReferralModule } from "../referral/referral.module";
import { SkillTaxonomyModule } from "../skill-taxonomy/skill-taxonomy.module";
import { UsersModule } from "../users/users.module";
import { VerificationModule } from "../verification/verification.module";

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
import { AdminProducerAccountTypeModule } from "./producer-account-type/admin-producer-account-type.module";
import { MetricsCache } from "./metrics/metrics-cache";
import { MetricsCacheListener } from "./metrics/metrics-cache.listener";
import { AdminReferralActionsService } from "./referrals/admin-referral-actions.service";
import { AdminReferralCodesService } from "./referrals/admin-referral-codes.service";
import { AdminReferralsController } from "./referrals/admin-referrals.controller";
import { AdminUsersController } from "./users/admin-users.controller";
import { AdminUsersService } from "./users/admin-users.service";
import { AdminProjectTypesModule } from "./project-types/admin-project-types.module";
import { AdminSkillTaxonomyController } from "./skill-taxonomy/admin-skill-taxonomy.controller";
import { SkillAdminService } from "./skill-taxonomy/skill-admin.service";
import { SkillGroupAdminService } from "./skill-taxonomy/skill-group-admin.service";
import { SkillSectionAdminService } from "./skill-taxonomy/skill-section-admin.service";
import { SkillTaxonomyWriteRepository } from "./skill-taxonomy/skill-taxonomy-write.repository";

/**
 * Back-office surface: everything the admin web app calls lives under
 * /v1/admin/**. The three moderation queues (projects, verifications,
 * reports) predate this module and stay in their feature modules; new admin
 * capabilities land here.
 */
@Module({
  imports: [
    PrismaModule,
    RedisModule,
    AuthModule,
    SkillTaxonomyModule,
    ReferralModule,
    AdminProjectTypesModule,
    // Round 4 set 3: /v1/admin/producer-account-types/**.
    AdminProducerAccountTypeModule,
    // Round 4 set 3: the producer's verification summary on user detail.
    VerificationModule,
    // Update 5: the full account restore (AccountRestoreService).
    UsersModule,
  ],
  controllers: [
    AdminAuthController,
    AdminUsersController,
    AdminAuditController,
    AdminBookingAttentionController,
    AdminMetricsController,
    AdminSkillTaxonomyController,
    AdminReferralsController,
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
    SkillTaxonomyWriteRepository,
    SkillGroupAdminService,
    SkillSectionAdminService,
    SkillAdminService,
    AdminReferralCodesService,
    AdminReferralActionsService,
  ],
})
export class AdminModule {}
