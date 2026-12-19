import { Controller, Get, Param, Query } from "@nestjs/common";

import {
  CreditListQuery,
  type CreditList,
  type ProducerPublicProfile,
  type TalentPublicProfile,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { Public } from "../../common/decorators/public.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";
import { CreditsService } from "../credits/credits.service";
import { ProducerService } from "../producer/producer.service";
import { TalentService } from "../talent/talent.service";

@RoleScope("PUBLIC")
@Controller({ path: "public", version: "1" })
export class PublicController {
  constructor(
    private readonly talent: TalentService,
    private readonly producer: ProducerService,
    private readonly credits: CreditsService,
  ) {}

  @Public()
  @Get("talents/:id")
  async getTalent(
    @Param("id") id: string,
    @CurrentUser() viewer: AuthUser | undefined,
  ): Promise<TalentPublicProfile> {
    // Sequential: visibility check first (cheap PK lookup), then commit to
    // the credits query. Avoids paying for credits I/O on HIDDEN profiles.
    // getPublicView decides visibility (PUBLIC to everyone; APPLICATIONS_ONLY
    // and HIDDEN only to a related producer), and the embedded credits panel
    // follows whatever it allowed.
    const bareView = await this.talent.getPublicView(id, viewer);
    // Credits are additive to the profile — degrade gracefully on transient
    // DB hiccups so the rest of the page still renders.
    const embedded = await this.credits
      .getEmbeddedCreditsForTalent(id)
      .catch(() => ({ credits: [], creditsTotal: 0 }));
    return { ...bareView, ...embedded };
  }

  @Public()
  @Get("talents/by-slug/:slug")
  async getTalentBySlug(
    @Param("slug") slug: string,
    @CurrentUser() viewer: AuthUser | undefined,
  ): Promise<TalentPublicProfile> {
    // Same payload + branching as the by-id read — only the lookup key
    // differs (share links carry the slug, not the cuid).
    const bareView = await this.talent.getPublicViewBySlug(slug, viewer);
    const embedded = await this.credits
      .getEmbeddedCreditsForTalent(bareView.id)
      .catch(() => ({ credits: [], creditsTotal: 0 }));
    return { ...bareView, ...embedded };
  }

  @Public()
  @Get("talents/:id/credits")
  async listTalentCredits(
    @Param("id") id: string,
    @Query(new ZodValidationPipe(CreditListQuery)) query: CreditListQuery,
    @CurrentUser() viewer: AuthUser | undefined,
  ): Promise<CreditList> {
    // Re-use getPublicView so visibility rules (HIDDEN profiles) still gate
    // access to the talent's work history. If the bare view is forbidden,
    // the credits drilldown is too — without us re-implementing the check.
    // Only the gate is used here, so the producer's `saved` lookup is skipped.
    await this.talent.getPublicView(id, viewer, { withSaved: false });
    return this.credits.listCreditsForTalent(id, query);
  }

  @Public()
  @Get("producers/:id")
  async getProducer(@Param("id") id: string): Promise<ProducerPublicProfile> {
    // Sequential for the same reasons as getTalent: producer existence +
    // soft-delete check first, then the productions query.
    const base = await this.producer.getPublicProfile(id);
    const embedded = await this.credits
      .getEmbeddedProductionsForProducer(id)
      .catch(() => ({ productions: [], productionsTotal: 0 }));
    return { ...base, ...embedded };
  }
}
