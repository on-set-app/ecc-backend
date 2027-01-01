import { Body, Controller, Get, HttpCode, Post } from "@nestjs/common";

import {
  MarkTabBadgeSeenInput as MarkTabBadgeSeenInputSchema,
  type MarkTabBadgeSeenInput,
  type TabBadges,
} from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { ZodValidationPipe } from "../../common/pipes/zod-validation.pipe";

import { TabBadgesService } from "./tab-badges.service";

// =============================================================================
// Update 5: the numbers on the app's tabs.
//   GET  /v1/me/badges       every tab number, in one light call
//   POST /v1/me/badges/seen  the talent opened the invitations list, or the
//                            producer opened a role's applicants / cleared
//                            the Projects tab; answers the fresh numbers
// =============================================================================

@RoleScope("AUTH")
@Controller({ path: "me/badges", version: "1" })
export class TabBadgesController {
  constructor(private readonly badges: TabBadgesService) {}

  @Get()
  async get(@CurrentUser() user: AuthUser): Promise<TabBadges> {
    return this.badges.get(user);
  }

  @Post("seen")
  @HttpCode(200)
  async markSeen(
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(MarkTabBadgeSeenInputSchema))
    body: MarkTabBadgeSeenInput,
  ): Promise<TabBadges> {
    return this.badges.markSeen(user, body);
  }
}
