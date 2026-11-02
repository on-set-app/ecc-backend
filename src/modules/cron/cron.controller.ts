import {
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import { SkipThrottle } from "@nestjs/throttler";

import { Public } from "../../common/decorators/public.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { NotFoundError } from "../../common/errors/app-error";
import { isCronJobName } from "../../infra/cron/cron.constants";

import { CronDispatcher, type CronRunResult } from "./cron-dispatcher.service";
import { CronInvokerGuard } from "./cron-invoker.guard";

// =============================================================================
// POST /v1/internal/cron/:name — Cloud Scheduler's door to the sweeps.
// -----------------------------------------------------------------------------
// @Public only in the app-JWT sense: CronInvokerGuard demands Cloud
// Scheduler's Google OIDC token instead. The sweep runs inside the request
// (Cloud Run allocates CPU only while one is open) and its failure is a 5xx,
// so Scheduler retries once and the "cron job failed" alert fires.
// Not throttled: the caller is authenticated and fires 8 jobs on a timetable.
// =============================================================================
@RoleScope("PUBLIC")
@Public()
@SkipThrottle()
@UseGuards(CronInvokerGuard)
@Controller({ path: "internal/cron", version: "1" })
export class CronController {
  constructor(private readonly dispatcher: CronDispatcher) {}

  @Post(":name")
  @HttpCode(HttpStatus.OK)
  run(@Param("name") name: string): Promise<CronRunResult> {
    if (!isCronJobName(name)) {
      throw new NotFoundError("Unknown cron job", undefined, { name });
    }
    return this.dispatcher.run(name);
  }
}
