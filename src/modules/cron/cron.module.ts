import { Module } from "@nestjs/common";
import { OAuth2Client } from "google-auth-library";

import type { CronJobSource } from "../../infra/cron/cron-lock.service";
import { AuthRateLimitSweepCron } from "../auth/auth-rate-limit-sweep.cron";
import { AuthModule } from "../auth/auth.module";
import { BookingAutoCompleteCron } from "../booking/booking-auto-complete.cron";
import { BookingModule } from "../booking/booking.module";
import { SavedRoleDeadlineCron } from "../discovery/saved-role-deadline.cron";
import { DiscoveryModule } from "../discovery/discovery.module";
import { ProjectDeadlineCron } from "../project/project-deadline.cron";
import { ProjectModule } from "../project/project.module";
import { SavedSearchCron } from "../saved-search/saved-search.cron";
import { SavedSearchModule } from "../saved-search/saved-search.module";
import { ScheduleCron } from "../schedule/schedule.cron";
import { ScheduleModule } from "../schedule/schedule.module";
import { TapeRetentionCron } from "../tape/tape-retention.cron";
import { TapeModule } from "../tape/tape.module";
import { ProducerVerificationExpiryCron } from "../verification/producer-verification-expiry.cron";
import { VerificationRetentionCron } from "../verification/verification-retention.cron";
import { VerificationModule } from "../verification/verification.module";

import { CronDispatcher } from "./cron-dispatcher.service";
import { CronInvokerGuard } from "./cron-invoker.guard";
import { CronController } from "./cron.controller";
import { CRON_ID_TOKEN_VERIFIER, CRON_JOB_SOURCES } from "./cron.tokens";

// The sources are listed here, explicitly: CronDispatcher refuses to boot if
// they do not cover CRON_JOB_NAMES exactly.
const SOURCES = [
  ScheduleCron,
  VerificationRetentionCron,
  ProducerVerificationExpiryCron,
  ProjectDeadlineCron,
  SavedRoleDeadlineCron,
  BookingAutoCompleteCron,
  TapeRetentionCron,
  SavedSearchCron,
  AuthRateLimitSweepCron,
] as const;

@Module({
  imports: [
    ScheduleModule,
    VerificationModule,
    ProjectModule,
    DiscoveryModule,
    BookingModule,
    TapeModule,
    SavedSearchModule,
    AuthModule,
  ],
  controllers: [CronController],
  providers: [
    CronDispatcher,
    CronInvokerGuard,
    { provide: CRON_ID_TOKEN_VERIFIER, useFactory: () => new OAuth2Client() },
    {
      provide: CRON_JOB_SOURCES,
      inject: [...SOURCES],
      useFactory: (...sources: CronJobSource[]) => sources,
    },
  ],
})
export class CronModule {}
