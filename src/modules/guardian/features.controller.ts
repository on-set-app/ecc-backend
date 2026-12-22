import { Controller, Get, Header } from "@nestjs/common";

import type { PublicFeatures } from "@shared";

import { Public } from "../../common/decorators/public.decorator";
import { RoleScope } from "../../common/decorators/role-scope.decorator";

import { GuardianMinors } from "./guardian-minors";

/** Long enough to spare the API at app start, short enough to flip a switch. */
const FEATURES_CACHE_SECONDS = 60;

// UX phase B7: GET /v1/public/features, anonymous and cacheable. What the app
// may offer before sign-in; no user data.
@RoleScope("PUBLIC")
@Controller({ path: "public", version: "1" })
export class FeaturesController {
  constructor(private readonly guardianMinors: GuardianMinors) {}

  @Public()
  @Get("features")
  @Header("Cache-Control", `public, max-age=${FEATURES_CACHE_SECONDS}`)
  features(): PublicFeatures {
    return { guardianMinors: this.guardianMinors.isOn() };
  }
}
