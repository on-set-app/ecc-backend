import { Controller, Get } from "@nestjs/common";

import type { HubView } from "@shared";

import {
  CurrentUser,
  type AuthUser,
} from "../../common/decorators/current-user.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";
import { Roles } from "../../common/decorators/roles.decorator";

import { HubService } from "./hub.service";

// =============================================================================
// HubController — the talent's "My work" home screen (ON-SET Phase 8).
// -----------------------------------------------------------------------------
// One route, one aggregate, always scoped to the caller. There is no
// parameterised variant: a hub is by definition the requesting talent's own,
// and a `/hub/:talentId` would be a surveillance endpoint wearing a home
// screen's name.
// =============================================================================
@RoleScope("TALENT")
@Controller({ path: "talents/me/hub", version: "1" })
@Roles("TALENT")
export class HubController {
  constructor(private readonly hub: HubService) {}

  @Get()
  async load(@CurrentUser() user: AuthUser): Promise<HubView> {
    return this.hub.load(user.userId);
  }
}
