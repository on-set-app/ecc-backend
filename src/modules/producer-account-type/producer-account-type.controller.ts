import { Controller, Get, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";

import { producerAccountTypesEtag } from "@shared";

import { Public } from "../../common/decorators/public.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { ifNoneMatchHits } from "../skill-taxonomy/etag";

import { ProducerAccountTypeService } from "./producer-account-type.service";

// =============================================================================
// GET /v1/taxonomy/producer-account-types — the live producer account types
// (round 4 set 3). Public (sign-up shows them before the profile exists) and
// under the app-wide throttlers. Archived types are included and flagged so
// a stored key keeps its label. ETag = revision; `no-cache` makes clients
// revalidate every time, as the skills read does.
// =============================================================================

export const PRODUCER_ACCOUNT_TYPES_CACHE_CONTROL = "no-cache";

@RoleScope("PUBLIC")
@Controller({ path: "taxonomy", version: "1" })
export class ProducerAccountTypeController {
  constructor(private readonly accountTypes: ProducerAccountTypeService) {}

  @Public()
  @Get("producer-account-types")
  async list(@Req() req: Request, @Res() res: Response): Promise<void> {
    res.setHeader("Cache-Control", PRODUCER_ACCOUNT_TYPES_CACHE_CONTROL);
    const revision = await this.accountTypes.revision();
    const etag = producerAccountTypesEtag(revision);
    if (ifNoneMatchHits(req.header("if-none-match"), etag)) {
      res.setHeader("ETag", etag);
      res.status(304).end();
      return;
    }
    const snapshot = await this.accountTypes.snapshot(revision);
    res.setHeader("ETag", producerAccountTypesEtag(snapshot.revision));
    res.status(200).json(snapshot.view);
  }
}
