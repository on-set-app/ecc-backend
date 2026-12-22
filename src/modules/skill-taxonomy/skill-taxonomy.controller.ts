import { Controller, Get, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";

import { skillTaxonomyEtag } from "@shared";

import { Public } from "../../common/decorators/public.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";

import { ifNoneMatchHits, LEVEL_SCALES_TAG } from "./etag";
import { SkillTaxonomyService } from "./skill-taxonomy.service";

// =============================================================================
// GET /v1/taxonomy/skills — the live skills taxonomy (round 3, decision 4).
// -----------------------------------------------------------------------------
// Public (pickers run before sign-up) and under the app-wide throttlers like
// every other route. Archived nodes are included and flagged so stored picks
// keep their labels. ETag = revision (UX phase B3a: and the level scales'
// tag); `no-cache` makes clients revalidate every time, which costs one
// revision lookup and an empty 304 when nothing changed.
// =============================================================================

export const SKILL_TAXONOMY_CACHE_CONTROL = "no-cache";

@RoleScope("PUBLIC")
@Controller({ path: "taxonomy", version: "1" })
export class SkillTaxonomyController {
  constructor(private readonly taxonomy: SkillTaxonomyService) {}

  @Public()
  @Get("skills")
  async skills(@Req() req: Request, @Res() res: Response): Promise<void> {
    res.setHeader("Cache-Control", SKILL_TAXONOMY_CACHE_CONTROL);
    const revision = await this.taxonomy.revision();
    const etag = skillTaxonomyEtag(revision, LEVEL_SCALES_TAG);
    if (ifNoneMatchHits(req.header("if-none-match"), etag)) {
      res.setHeader("ETag", etag);
      res.status(304).end();
      return;
    }
    const snapshot = await this.taxonomy.snapshot(revision);
    res.setHeader(
      "ETag",
      skillTaxonomyEtag(snapshot.revision, LEVEL_SCALES_TAG),
    );
    res.status(200).json(snapshot.view);
  }
}
