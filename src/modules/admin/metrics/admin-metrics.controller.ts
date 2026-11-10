import { Controller, Get, Query } from "@nestjs/common";

import {
  ActivityQuery as ActivityQuerySchema,
  MetricsRangeQuery as MetricsRangeQuerySchema,
  type ActivityFeed,
  type ActivityQuery,
  type AdminQueues,
  type MetricsFunnel,
  type MetricsGeo,
  type MetricsOverview,
  type MetricsRangeQuery,
  type MetricsTeam,
} from "@shared";

import { RoleScope } from "../../../common/decorators/role-scope.decorator";
import { Roles } from "../../../common/decorators/roles.decorator";
import { ZodValidationPipe } from "../../../common/pipes/zod-validation.pipe";

import { AdminMetricsActivityService } from "./admin-metrics-activity.service";
import { AdminMetricsFunnelService } from "./admin-metrics-funnel.service";
import { AdminMetricsOverviewService } from "./admin-metrics-overview.service";
import { AdminMetricsQueuesService } from "./admin-metrics-queues.service";
import { AdminMetricsTeamService } from "./admin-metrics-team.service";

// Read-only aggregates for the back-office Control Room. No audit rows:
// these are views over counts, not access to a record.
//
// GET /v1/admin/metrics/queues
// GET /v1/admin/metrics/activity?limit=&before=
// GET /v1/admin/metrics/overview?range=7d|30d|90d|12m
// GET /v1/admin/metrics/funnel?range=
// GET /v1/admin/metrics/geo
// GET /v1/admin/metrics/team?range=
@RoleScope("ADMIN")
@Controller({ path: "admin/metrics", version: "1" })
@Roles("ADMIN")
export class AdminMetricsController {
  constructor(
    private readonly queuesService: AdminMetricsQueuesService,
    private readonly activityService: AdminMetricsActivityService,
    private readonly overviewService: AdminMetricsOverviewService,
    private readonly funnelService: AdminMetricsFunnelService,
    private readonly teamService: AdminMetricsTeamService,
  ) {}

  @Get("queues")
  queues(): Promise<AdminQueues> {
    return this.queuesService.queues();
  }

  @Get("activity")
  activity(
    @Query(new ZodValidationPipe(ActivityQuerySchema)) query: ActivityQuery,
  ): Promise<ActivityFeed> {
    return this.activityService.feed(query);
  }

  @Get("overview")
  overview(
    @Query(new ZodValidationPipe(MetricsRangeQuerySchema))
    query: MetricsRangeQuery,
  ): Promise<MetricsOverview> {
    return this.overviewService.overview(query.range);
  }

  @Get("funnel")
  funnel(
    @Query(new ZodValidationPipe(MetricsRangeQuerySchema))
    query: MetricsRangeQuery,
  ): Promise<MetricsFunnel> {
    return this.funnelService.funnel(query.range);
  }

  @Get("geo")
  geo(): Promise<MetricsGeo> {
    return this.overviewService.geo();
  }

  @Get("team")
  team(
    @Query(new ZodValidationPipe(MetricsRangeQuerySchema))
    query: MetricsRangeQuery,
  ): Promise<MetricsTeam> {
    return this.teamService.team(query.range);
  }
}
