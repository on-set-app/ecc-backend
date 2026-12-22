import { Inject, Injectable } from "@nestjs/common";

import { AppConfigService } from "../../config/config.service";

// =============================================================================
// UX phase B7: the GUARDIAN_MINORS switch, as the services read it.
// -----------------------------------------------------------------------------
// Off (the default), every account and role is for adults exactly as before
// B7, and a guardian-managed profile reaches nobody. Read on every call, never
// cached in a service, so every rule in a request sees one answer source.
// =============================================================================

@Injectable()
export class GuardianMinors {
  constructor(
    @Inject(AppConfigService)
    private readonly config: Pick<AppConfigService, "guardianMinors">,
  ) {}

  /** Unit specs: a switch fixed on or off. */
  static fixed(on: boolean): GuardianMinors {
    return new GuardianMinors({ guardianMinors: { enabled: on } });
  }

  isOn(): boolean {
    return this.config.guardianMinors.enabled;
  }
}
