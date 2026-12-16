import { Controller, Get, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";

import { projectTypeTaxonomyEtag } from "@shared";

import { Public } from "../../common/decorators/public.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { ifNoneMatchHits } from "../skill-taxonomy/etag";

import { ProjectTypeTaxonomyService } from "./project-type-taxonomy.service";

// =============================================================================
// GET /v1/taxonomy/project-types — the live project type list (round 4 set 3,
// contract §3.1). Public (the project wizard and the filter sheet read it)
// and under the app-wide throttlers. Archived nodes are included and flagged
// so a stored key keeps its label. ETag = revision; `no-cache` makes clients
// revalidate every time: one revision lookup and an empty 304 when nothing
// changed. Same behaviour as the skills read.
// =============================================================================

export const PROJECT_TYPE_TAXONOMY_CACHE_CONTROL = "no-cache";

@RoleScope("PUBLIC")
@Controller({ path: "taxonomy", version: "1" })
export class ProjectTypeTaxonomyController {
  constructor(private readonly taxonomy: ProjectTypeTaxonomyService) {}

  @Public()
  @Get("project-types")
  async projectTypes(@Req() req: Request, @Res() res: Response): Promise<void> {
    res.setHeader("Cache-Control", PROJECT_TYPE_TAXONOMY_CACHE_CONTROL);
    const revision = await this.taxonomy.revision();
    const etag = projectTypeTaxonomyEtag(revision);
    if (ifNoneMatchHits(req.header("if-none-match"), etag)) {
      res.setHeader("ETag", etag);
      res.status(304).end();
      return;
    }
    const snapshot = await this.taxonomy.snapshot(revision);
    res.setHeader("ETag", projectTypeTaxonomyEtag(snapshot.revision));
    res.status(200).json(snapshot.view);
  }
}
